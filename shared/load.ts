import type { PaseoAgentProvider, PaseoApi } from "@getpaseo/client";

export interface HostLoadProbe {
  /** Running agents plus agents with live background work across the whole host. */
  active: number | null;
  /** Whether the selected provider and model are currently usable. */
  available: boolean | null;
  reason: string;
}

interface ProbeValue<T> {
  value: T;
  reason: string;
}

const MAX_AGENT_PAGES = 50;
const AGENT_PAGE_SIZE = 200;

async function countHostLoad(
  api: PaseoApi
): Promise<ProbeValue<number | null>> {
  let active = 0;
  let cursor: string | undefined;
  const seenCursors = new Set<string>();

  for (let pageNumber = 0; pageNumber < MAX_AGENT_PAGES; pageNumber++) {
    const result = await api.agents.list({
      scope: "active",
      includeBackground: true,
      filter: { includeBackground: true },
      page: { limit: AGENT_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
    });
    for (const { agent } of result.entries) {
      if (agent.status === "running" || (agent.backgroundWork?.count ?? 0) > 0)
        active++;
    }

    if (!result.pageInfo.hasMore) {
      return {
        value: active,
        reason: `Host load count complete across ${pageNumber + 1} page(s).`,
      };
    }

    const nextCursor = result.pageInfo.nextCursor;
    if (!nextCursor || seenCursors.has(nextCursor)) {
      return {
        value: null,
        reason:
          "Host load count is unknown because the agent listing returned an incomplete cursor.",
      };
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    value: null,
    reason:
      "Host load count is unknown because the agent listing exceeded the pagination limit.",
  };
}

function splitModel(
  model: string
): { provider: string; modelId: string } | null {
  const separator = model.indexOf("/");
  if (separator <= 0 || separator === model.length - 1) return null;
  return {
    provider: model.slice(0, separator),
    modelId: model.slice(separator + 1),
  };
}

async function checkProviderModel(
  api: PaseoApi,
  cwd: string,
  selectedModel: string
): Promise<ProbeValue<boolean | null>> {
  const parsed = splitModel(selectedModel);
  if (!parsed) {
    return { value: null, reason: "Provider/model selection is malformed." };
  }

  const availability = await api.providers.listAvailable();
  if (availability.error) {
    return {
      value: null,
      reason: `Provider availability is unknown: ${availability.error}`,
    };
  }
  const provider = availability.providers.find(
    (entry) => entry.provider === parsed.provider
  );
  if (!provider) {
    return {
      value: false,
      reason: `Provider ${parsed.provider} is not configured on this host.`,
    };
  }
  if (!provider.available) {
    return {
      value: false,
      reason: provider.error
        ? `Provider ${parsed.provider} is unavailable: ${provider.error}`
        : `Provider ${parsed.provider} is unavailable.`,
    };
  }

  const models = await api.providers.listModels(
    parsed.provider as PaseoAgentProvider,
    { cwd }
  );
  if (models.error) {
    return {
      value: null,
      reason: `Model availability is unknown: ${models.error}`,
    };
  }
  if (!models.models) {
    return {
      value: null,
      reason:
        "Model availability is unknown because the model list is missing.",
    };
  }
  const selected = models.models.find(
    (entry) =>
      entry.id === parsed.modelId || entry.aliases?.includes(parsed.modelId)
  );
  if (!selected) {
    return {
      value: false,
      reason: `Model ${parsed.modelId} is not available from provider ${parsed.provider} in the selected workspace.`,
    };
  }
  if (selected.isSelectable === false) {
    return {
      value: false,
      reason: `Model ${parsed.modelId} is not selectable from provider ${parsed.provider}.`,
    };
  }
  return {
    value: true,
    reason: `Provider ${parsed.provider} and model ${parsed.modelId} are available in the selected workspace.`,
  };
}

/** Probe current host load and the selected model using Paseo's SDK. */
export async function probe(
  api: PaseoApi,
  workspace: string,
  model: string
): Promise<HostLoadProbe> {
  const [loadResult, workspaceResult] = await Promise.allSettled([
    countHostLoad(api),
    api.workspaces.ref(workspace).refresh(),
  ]);

  let active: number | null = null;
  const reasons: string[] = [];
  if (loadResult.status === "fulfilled") {
    active = loadResult.value.value;
    reasons.push(loadResult.value.reason);
  } else {
    reasons.push(
      "Host load count is unknown because the agent listing failed."
    );
  }

  let available: boolean | null = null;
  if (workspaceResult.status !== "fulfilled") {
    reasons.push(
      "Provider/model availability is unknown because the selected workspace could not be read."
    );
  } else if (!workspaceResult.value) {
    reasons.push(
      "Provider/model availability is unknown because the selected workspace no longer exists."
    );
  } else {
    const cwd =
      workspaceResult.value.workspaceDirectory ||
      workspaceResult.value.projectRootPath;
    if (!cwd) {
      reasons.push(
        "Provider/model availability is unknown because the selected workspace has no directory."
      );
    } else {
      try {
        const modelResult = await checkProviderModel(api, cwd, model);
        available = modelResult.value;
        reasons.push(modelResult.reason);
      } catch (error) {
        reasons.push(
          `Provider/model availability is unknown because the SDK probe failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }
  }

  return { active, available, reason: reasons.join(" ") };
}
