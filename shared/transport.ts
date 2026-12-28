import type { PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import { usageSchema, type UsageSnapshot } from "./cost";

export type AgentTurnStatus = "running" | "idle" | "error" | "permission" | "closed" | "missing";

export interface CompletedTurn {
  status: AgentTurnStatus;
  text: string;
  messageId: string | null;
  turnId: string | null;
  costUsd: number | null;
  usageKnown: boolean;
  usage: UsageSnapshot | null;
}

export interface ProjectHost {
  serverId: string;
  api: PaseoApi;
}

export interface ProjectWorkspace {
  serverId: string;
  workspaceId: string;
}

export interface ProjectWorkspaceMatch {
  projectKey: string;
  branch: string | null;
  workspaceKind: PaseoWorkspace["workspaceKind"];
}

export interface IdleAgentInput {
  provider: string;
  codexMode?: "auto" | "auto-review" | "full-access";
  title: string;
  idempotencyKey: string;
  requestId?: string;
  systemPrompt?: string;
}

type TimelineEntry = {
  turnId?: string;
  item: {
    type: string;
    text?: string;
    messageId?: string;
    clientMessageId?: string;
    name?: string;
  };
};

/** Create a persistent session without starting a provider turn. */
export async function createIdleAgent(
  api: PaseoApi,
  workspaceId: string,
  input: IdleAgentInput,
): Promise<string> {
  const agent = await api.workspaces.ref(workspaceId).agents.create({
    config: {
      provider: input.provider,
      ...(input.codexMode && /^codex(\/|$)/.test(input.provider)
        ? { modeId: input.codexMode }
        : {}),
      ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
    },
    metadata: { "legion.member": true },
    title: input.title,
    idempotencyKey: input.idempotencyKey,
    ...(input.requestId ? { requestId: input.requestId } : {}),
  });
  return agent.id;
}

/** Send once using a stable message id so retries are deduplicated by Paseo. */
export async function sendOnce(
  api: PaseoApi,
  agentId: string,
  text: string,
  messageId: string,
): Promise<void> {
  await api.agents.ref(agentId).send(text, {
    messageId,
    activeTurnBehavior: "queue",
  });
}

function requestedMessageIndex(entries: readonly TimelineEntry[], messageId: string): number {
  return entries.findIndex(
    ({ item }) =>
      item.type === "user_message" &&
      (item.messageId === messageId || item.clientMessageId === messageId),
  );
}

function isTurnTrigger(item: TimelineEntry["item"]): boolean {
  return (
    item.type === "user_message" ||
    item.type === "provider_switch" ||
    (item.type === "tool_call" &&
      [
        "heartbeat",
        "agent_message",
        "agent_finished",
        "agent_errored",
        "agent_needs_permission",
        "agent_closed",
      ].includes(item.name ?? ""))
  );
}

function assistantForRequest(entries: readonly TimelineEntry[], requestIndex: number) {
  const requestTurnId = entries[requestIndex]?.turnId;
  const assistants = entries.filter((entry) => entry.item.type === "assistant_message");
  if (requestTurnId) return assistants.filter((entry) => entry.turnId === requestTurnId).at(-1);

  const nextTrigger = entries.findIndex(
    (entry, index) => index > requestIndex && isTurnTrigger(entry.item),
  );
  return entries
    .slice(requestIndex + 1, nextTrigger < 0 ? undefined : nextTrigger)
    .filter((entry) => entry.item.type === "assistant_message")
    .at(-1);
}

/**
 * Read a finished turn. Requested message IDs page back through recent turns,
 * and the assistant response must share the matching request's turn when known.
 */
export async function readCompletedTurn(
  api: PaseoApi,
  agentId: string,
  requestedMessageId?: string,
  detectIdle = false,
): Promise<CompletedTurn> {
  const ref = api.agents.ref(agentId);
  const snapshot = (await ref.refresh())?.agent;
  const status: AgentTurnStatus = !snapshot
    ? "missing"
    : snapshot.pendingPermissions?.length ||
        (snapshot.requiresAttention && snapshot.attentionReason === "permission")
      ? "permission"
      : snapshot.status === "running" || snapshot.status === "initializing"
        ? "running"
        : snapshot.status === "error"
          ? "error"
          : snapshot.status === "closed"
            ? "closed"
            : "idle";
  const usage = snapshot?.lastUsage;
  const tokenUsage = usageSchema.partial().safeParse(usage).data ?? null;
  const snapshotCost =
    typeof usage?.totalCostUsd === "number" && Number.isFinite(usage.totalCostUsd)
      ? usage.totalCostUsd
      : null;

  const empty = (nextStatus: AgentTurnStatus): CompletedTurn => ({
    status: nextStatus,
    text: "",
    messageId: null,
    turnId: null,
    costUsd: snapshotCost,
    usageKnown: snapshotCost !== null,
    usage: tokenUsage,
  });
  if (status !== "idle") return empty(status);

  let page = await ref.timeline.refetch({
    direction: "tail",
    limit: requestedMessageId ? 100 : 1,
    wholeTurns: true,
  });
  let entries: TimelineEntry[] = page.entries;
  if (requestedMessageId) {
    let index = requestedMessageIndex(entries, requestedMessageId);
    let pages = 0;
    while (index < 0 && page.hasOlder && page.startCursor && pages < 20) {
      const previousCursor = page.startCursor;
      page = await ref.timeline.refetch({
        direction: "before",
        cursor: previousCursor,
        limit: 100,
        wholeTurns: true,
      });
      pages++;
      if (page.entries.length === 0) break;
      entries = [...page.entries, ...entries];
      index = requestedMessageIndex(entries, requestedMessageId);
      if (
        page.startCursor &&
        page.startCursor.epoch === previousCursor.epoch &&
        page.startCursor.seq === previousCursor.seq
      ) {
        break;
      }
    }
    if (index < 0) return empty("missing");

    const answer = assistantForRequest(entries, index);
    if (!answer || answer.item.type !== "assistant_message") {
      if (detectIdle && !entries.slice(index + 1).some((e) => isTurnTrigger(e.item)))
        return empty("idle");
      return empty("missing");
    }
    const latestAssistant = [...entries]
      .reverse()
      .find((entry) => entry.item.type === "assistant_message");
    const isLatestTurn =
      answer.turnId && latestAssistant?.turnId
        ? answer.turnId === latestAssistant.turnId
        : answer.item.messageId === latestAssistant?.item.messageId;
    const costUsd = isLatestTurn ? snapshotCost : null;
    return {
      status: "idle",
      text: answer.item.text ?? "",
      messageId: answer.item.messageId ?? null,
      turnId: answer.turnId ?? null,
      costUsd,
      usageKnown: costUsd !== null,
      usage: isLatestTurn ? tokenUsage : null,
    };
  }

  const latest = [...entries].reverse().find((entry) => entry.item.type === "assistant_message");
  if (!latest || latest.item.type !== "assistant_message") return empty("missing");
  return {
    status: "idle",
    text: latest.item.text ?? "",
    messageId: latest.item.messageId ?? null,
    turnId: latest.turnId ?? null,
    costUsd: snapshotCost,
    usageKnown: snapshotCost !== null,
    usage: tokenUsage,
  };
}

function checkoutCategory(kind: PaseoWorkspace["workspaceKind"]): "worktree" | "checkout" | null {
  if (kind === "worktree") return "worktree";
  if (kind === "checkout" || kind === "local_checkout") return "checkout";
  return null;
}

/**
 * Find a workspace for the same remote repository, branch, and worktree class.
 * Project IDs are host-local; project keys and branches identify safe matches.
 */
export async function selectProjectWorkspace(
  hosts: readonly ProjectHost[],
  match: ProjectWorkspaceMatch,
  preferredServerId?: string,
  preferredWorkspaceId?: string,
): Promise<ProjectWorkspace | null> {
  if (!match.projectKey.startsWith("remote:") || !match.branch) return null;
  const category = checkoutCategory(match.workspaceKind);
  if (!category) return null;

  const ordered = preferredServerId
    ? [...hosts].sort(
        (a, b) =>
          Number(b.serverId === preferredServerId) - Number(a.serverId === preferredServerId),
      )
    : hosts;
  const results = await Promise.all(
    ordered.map(async ({ api, serverId }) => {
      try {
        const result = await api.workspaces.list();
        const candidates = result.entries.filter((workspace) => {
          const candidateBranch = workspace.branch ?? workspace.project?.checkout.currentBranch;
          return (
            workspace.project?.projectKey === match.projectKey &&
            candidateBranch === match.branch &&
            checkoutCategory(workspace.workspaceKind) === category
          );
        });
        const preferred =
          serverId === preferredServerId && preferredWorkspaceId
            ? candidates.find((workspace) => workspace.id === preferredWorkspaceId)
            : undefined;
        if (preferred) return { serverId, workspaceId: preferred.id };
        if (candidates.length !== 1) return null;
        return { serverId, workspaceId: candidates[0].id };
      } catch {
        return null;
      }
    }),
  );
  return results.find((candidate): candidate is ProjectWorkspace => candidate !== null) ?? null;
}
