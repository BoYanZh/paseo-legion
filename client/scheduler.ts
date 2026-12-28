import type { PluginClientContext } from "@getpaseo/plugin/client";
import { sync, listing } from "../shared/background";
import type { State } from "../shared/campaign";
import { Controller, type Network } from "./runtime";

// The panel is a view. Switching to a conversation may unmount it while its
// layout tab (and the tab-bound setState callback) remain valid.
export class CampaignScheduler {
  private runs = new Map<string, ReturnType<typeof createRun>>();
  constructor(private client: Pick<PluginClientContext, "workspaceLayout" | "rpc">) {}
  async list(workspace: string) {
    return typeof this.client.rpc === "function" ? this.client.rpc(listing, { workspace }) : [];
  }
  async load(workspace: string, id: string) {
    const r = await this.client.rpc(sync, { id, workspace, revision: -1, action: "sync" });
    if (!r.state) throw Error("找不到任务");
    return r.state;
  }
  get(workspace: string, tab: string, initial: State, net: Network, persist: (s: State) => void) {
    const key = JSON.stringify([workspace, tab]);
    const old = this.runs.get(key);
    if (old) {
      old.ctl.net = net;
      old.persist = persist;
      return old;
    }
    const run = createRun(initial, net, persist, this.client);
    this.runs.set(key, run);
    run.attach = () => {
      if (this.runs.get(key) !== run) return;
      const layout = this.client.workspaceLayout(workspace);
      const check = () => {
        try {
          if (!layout.get().tabs.some((t) => t.id === tab)) {
            this.release(key);
            return false;
          }
          return true;
        } catch {
          return false;
        }
      };
      run.pulse = async () => {
        if (check()) await run.ctl.tick();
      };
      run.unsubscribe = layout.subscribe(() => {
        check();
      });
      run.timer = setInterval(() => void run.pulse(), 3500);
      void run.pulse();
    };
    return run;
  }
  private release(key: string) {
    const run = this.runs.get(key);
    if (!run) return;
    this.runs.delete(key);
    run.ctl.dispose();
    if (run.timer) clearInterval(run.timer);
    run.unsubscribe?.();
    run.listeners.clear();
  }
  dispose() {
    for (const key of this.runs.keys()) this.release(key);
  }
}
function createRun(
  initial: State,
  net: Network,
  persist: (s: State) => void,
  client: Pick<PluginClientContext, "rpc">,
) {
  const listeners = new Set<() => void>();
  const ctl = new Controller(JSON.parse(JSON.stringify(initial)), net, () => {
    if (ctl.disposed) return;
    publish();
    if (typeof client.rpc === "function" && ctl.s.id) void exchange("sync", true);
  });
  function publish() {
    run.persist(JSON.parse(JSON.stringify(ctl.s)));
    for (const notify of listeners) notify();
  }
  let revision = -1,
    active = "",
    generation = 0,
    queue = Promise.resolve(),
    polling = false;
  function exchange(
    action: "sync" | "stop" | "member",
    write = false,
    key?: Parameters<Controller["changeMember"]>[0],
    model?: string,
  ) {
    const id = ctl.s.id;
    if (!id || ctl.disposed) return Promise.resolve();
    const payload: State = JSON.parse(JSON.stringify(ctl.s));
    if (write || action !== "sync") generation++;
    const seq = generation;
    queue = queue
      .then(async () => {
        if (active !== id) {
          revision = -1;
          active = id;
        }
        const first = revision === -1;
        const result = await client.rpc(sync, {
          id,
          workspace: net.workspace,
          revision,
          action,
          ...(key ? { key } : {}),
          ...(model ? { model } : {}),
          ...(first || write ? { state: payload } : {}),
        });
        if (ctl.disposed || ctl.s.id !== id) return;
        if (seq !== generation && !write && !first) return;
        revision = result.revision;
        if (result.state && (seq === generation || result.conflict)) ctl.s = result.state;
        if (result.conflict && !first) ctl.s.notice = "后台进度已更新，请重新操作。";
        if (result.state || result.conflict) publish();
      })
      .catch((e) => {
        if (!ctl.disposed && ctl.s.id === id) {
          ctl.s.notice = "后台同步失败，请核对状态：" + String(e);
          publish();
        }
      });
    return queue;
  }
  if (typeof client.rpc === "function") {
    ctl.tick = async () => {
      if (polling || !ctl.s.id) return;
      polling = true;
      try {
        await exchange("sync");
      } finally {
        polling = false;
      }
    };
    ctl.stop = () => exchange("stop");
    ctl.changeMember = (key, model) => exchange("member", false, key, model);
  }
  const run = {
    ctl,
    listeners,
    persist,
    attach: () => {},
    pulse: async () => {},
    timer: undefined as ReturnType<typeof setInterval> | undefined,
    unsubscribe: undefined as (() => void) | undefined,
    watch(notify: () => void) {
      listeners.add(notify);
      if (!run.timer) run.attach();
      return () => {
        listeners.delete(notify);
      };
    },
  };
  return run;
}
