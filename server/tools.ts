import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import { begin, fresh, type State } from "../shared/campaign";

export interface LegionToolApi {
  start(state: State, requester: string, paseo: PaseoApi): Promise<string>;
  status(id: string, requester: string): Promise<State>;
  stop(id: string, requester: string): Promise<void>;
}

const assignment = z.object({
  member: z.enum(["scout", "reviewer", "a", "b"]),
  server: z.string().min(1),
  workspace: z.string().min(1),
  model: z.string().min(1).optional(),
});

export function registerTools(server: PluginServerContext, api: LegionToolApi) {
  const start = defineAgentTool({
    name: "legion_start",
    title: "Start Legion",
    description:
      "Start a Legion campaign only when the user explicitly asks to delegate this task to Legion or a multi-agent squad. Start read-only research by default. For code work, start the scout and require user approval of the briefing before any engineer writes. Use explicit remote member assignments only when the user named those machines and workspaces.",
    input: z.object({
      task: z.string().trim().min(1).max(12000).describe("The user's requested campaign goal"),
      mode: z.enum(["research", "code"]).default("research"),
      formation: z.enum(["relay", "pincer", "race", "cover"]).default("relay"),
      reserve5hPct: z.number().min(0).max(100).optional(),
      reserveWeeklyPct: z.number().min(0).max(100).optional(),
      strictQuota: z.boolean().optional(),
      budgetUsd: z.number().positive().max(10000).optional(),
      minutes: z.number().int().positive().max(10080).optional(),
      assignments: z
        .array(assignment)
        .max(4)
        .optional()
        .describe(
          "Optional explicit assignments for scout, reviewer, or engineers a/b. Each requires a server ID and workspace ID the user named.",
        ),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId)
        return { text: "Cannot start Legion because this agent has no workspace.", isError: true };
      const current = await paseo.workspaces.ref(agent.workspaceId).refresh();
      if (!current)
        return {
          text: "Cannot start Legion because the current workspace is no longer available.",
          isError: true,
        };
      const state = fresh(agent.workspaceId);
      state.task = input.task;
      state.mode = input.mode;
      state.formation = input.formation;
      state.codexMode = "auto-review";
      if (input.reserve5hPct !== undefined) state.reserve5 = String(input.reserve5hPct);
      if (input.reserveWeeklyPct !== undefined) state.reserveWeek = String(input.reserveWeeklyPct);
      state.strictQuota = input.strictQuota ?? false;
      if (input.budgetUsd !== undefined) state.budget = String(input.budgetUsd);
      if (input.minutes !== undefined) state.minutes = String(input.minutes);

      const members = new Set<string>();
      for (const item of input.assignments ?? []) {
        if (members.has(item.member))
          return {
            text: `Member ${item.member} has more than one host assignment.`,
            isError: true,
          };
        members.add(item.member);
        const directory = await paseo.hosts.list();
        const local = directory.self.serverId === item.server;
        const host = directory.hosts.find((candidate) => candidate.serverId === item.server);
        if (!local && (!host || !host.enabled || host.status !== "online"))
          return {
            text: `The requested host ${item.server} is not an enabled online Paseo host.`,
            isError: true,
          };
        let remote: PaseoApi | undefined;
        const hostLabel = local ? directory.self.label : (host?.label ?? item.server);
        try {
          remote = local ? paseo : await paseo.hosts.client(item.server);
          const workspace = await remote.workspaces.ref(item.workspace).refresh();
          if (!workspace)
            return {
              text: `Workspace ${item.workspace} is unavailable on ${hostLabel}.`,
              isError: true,
            };
        } catch (error) {
          return {
            text: `Cannot access the requested workspace on ${hostLabel}: ${String(error)}`,
            isError: true,
          };
        } finally {
          if (!local) await remote?.dispose();
        }
        const member = state.team.find((candidate) => candidate.key === item.member)!;
        member.server = local ? "" : item.server;
        member.workspace = item.workspace;
        member.auto = false;
        member.label = hostLabel;
        if (item.model) member.model = item.model;
      }

      begin(state);
      const id = await api.start(state, agent.id, paseo);
      return {
        text: `Started Legion campaign ${id} in ${input.mode} mode. The scout is beginning the initial review.`,
        structuredContent: { id, workspaceId: agent.workspaceId, phase: state.phase },
      };
    },
  });

  const status = defineAgentTool({
    name: "legion_status",
    title: "Check Legion status",
    description:
      "Check progress for a Legion campaign started by this agent. Campaign access is restricted to its requesting agent.",
    input: z.object({ id: z.string().min(1).describe("Campaign ID returned by legion_start") }),
    async execute({ id }, { agent }) {
      const state = await api.status(id, agent.id);
      const cost = state.sessions.reduce((sum, session) => sum + (session.cost ?? 0), 0);
      const result = {
        id: state.id,
        task: state.task,
        phase: state.phase,
        hold: state.hold,
        notice: state.notice,
        knownCostUsd: cost,
        unknownCostSessions: state.sessions.filter((t) => t.cost === null).length,
        estimatedCostUsd: state.sessions.reduce(
          (n, t) =>
            n +
            (t.actualCostUsd === undefined
              ? Math.max(t.rolloutCostUsd ?? 0, t.estimatedCostUsd ?? 0)
              : 0),
          0,
        ),
        quota: state.quota,
        reserve5hPct: state.reserve5,
        reserveWeeklyPct: state.reserveWeek,
        strictQuota: state.strictQuota,
        reports: state.reports.slice(-5),
        recentLog: state.log.slice(0, 5),
      };
      return { text: JSON.stringify(result), structuredContent: result };
    },
  });

  const stop = defineAgentTool({
    name: "legion_stop",
    title: "Stop Legion",
    description:
      "Stop a Legion campaign started by this agent. This interrupts its running member sessions and stops further dispatch.",
    input: z.object({ id: z.string().min(1).describe("Campaign ID returned by legion_start") }),
    async execute({ id }, { agent }) {
      await api.stop(id, agent.id);
      return { text: `Stopped Legion campaign ${id}.`, structuredContent: { id, stopped: true } };
    },
  });

  return server.addHook("agent.open.before", async ({ request }) => {
    if (
      request.purpose !== "interactive" ||
      request.background ||
      !request.workspaceId ||
      !request.capabilities.tools ||
      request.labels["legion/member"] === "true" ||
      request.metadata["legion.member"] === true ||
      request.metadata["legion.launch"] !== undefined
    )
      return;
    const names = new Set(request.tools.map((tool) => tool.name));
    const add = [start, status, stop].filter((tool) => !names.has(tool.name));
    if (!add.length) return;
    return { ...request, tools: [...request.tools, ...add] };
  });
}
