import type { Network } from "./runtime";
import { selectProjectWorkspace } from "./transport";
import { probe } from "./load";
import type { State } from "../shared/campaign";

type Candidate = {
  server: string;
  workspace: string;
  active: number | null;
  available: boolean | null;
  reason: string;
};
async function bounded<T>(op: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      op,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("主机查询超时")), 8000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function candidates(net: Network, model: string) {
  const source = await bounded(
    net.api("").workspaces.ref(net.workspace).refresh()
  ).catch(() => null);
  if (!source)
    return [
      {
        server: "",
        workspace: net.workspace,
        available: null,
        active: null,
        reason: "源工作区信息不可用",
      },
    ];
  const projectKey = source.project?.projectKey;
  const branch = source.branch ?? source.project?.checkout.currentBranch;
  const servers = ["", ...new Set(net.online.filter(Boolean))];
  const found = await Promise.all(
    servers.map(async (server): Promise<Candidate | null> => {
      let workspace = net.workspace;
      try {
        const api = net.api(server);
        if (server) {
          if (!projectKey?.startsWith("remote:") || !branch) return null;
          const match = await bounded(
            selectProjectWorkspace([{ api, serverId: server }], {
              projectKey,
              branch,
              workspaceKind: source.workspaceKind,
            })
          );
          if (!match) return null;
          workspace = match.workspaceId;
        }
        return {
          server,
          workspace,
          ...(await bounded(probe(api, workspace, model))),
        };
      } catch (e) {
        return server
          ? null
          : {
              server,
              workspace,
              active: null,
              available: null,
              reason: String(e),
            };
      }
    })
  );
  return found.filter((x): x is Candidate => !!x);
}

// Reserve synchronously after the probes. A sibling finishing its probes in the
// same event-loop turn sees the first assignment before creating either agent.
export function choose(s: State, options: Candidate[]) {
  const scored = options.map((o) => {
    const assigned = [...s.jobs, ...s.support].filter(
      (j) =>
        j.status !== "done" &&
        s.sessions.some((t) => t.key === j.target && t.server === o.server)
    ).length;
    return { ...o, assigned, score: (o.active ?? 0) + assigned };
  });
  const usable = scored.filter((x) => x.available === true);
  const measured = usable.filter((x) => x.active !== null);
  const local = scored.find((x) => !x.server && x.available !== false);
  const selected =
    measured.sort((a, b) => a.score - b.score || a.assigned - b.assigned)[0] ??
    usable.find((x) => !x.server) ??
    usable[0] ??
    local;
  const details = scored
    .map(
      (x) =>
        (x.server || "本机") +
        " 活跃 " +
        (x.active ?? "未知") +
        " / 已派 " +
        x.assigned +
        " / " +
        (x.available === true
          ? "模型可用"
          : x.available === false
          ? "模型不可用"
          : "模型未知") +
        " " +
        x.reason
    )
    .join("；");
  if (!selected) throw Error("没有可用的目标模型。" + details);
  return {
    ...selected,
    details:
      details +
      (selected.available === null
        ? " · 模型信息不足，回退当前工作区"
        : selected.active === null
        ? " · 活跃数未知，按可用性回退"
        : ""),
  };
}
