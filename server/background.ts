import type { PluginServerContext } from "@getpaseo/plugin/server";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { sync, listing } from "../shared/background";
import { campaign, type State } from "../shared/campaign";
import { Controller, type Network } from "../shared/runtime";
import { localMeter } from "./rollout";
import { guard } from "./quota";
import { wake } from "./wake";
import { watch, type WatchMeta } from "./watch";
import { registerTools } from "./tools";

type RecordData = {
  workspace: string;
  requester: string;
  revision: number;
  state: State;
  meta: WatchMeta;
  retry?: { count: number; after: number };
};
export function background(
  server: PluginServerContext,
  root = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "legion-runs"),
) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  let local: import("@getpaseo/client").PaseoApi;
  const bind = (api: typeof local) => {
    if (api) local = api;
  };
  server.addHook("agent.turn.after", async (_, ctx) => {
    bind(ctx.paseo);
  });
  server.addHook("agent.turn.before", async (_, ctx) => {
    bind(ctx.paseo);
  });
  const peers = new Map<string, Awaited<ReturnType<typeof local.hosts.client>>>();
  let closed = false;
  function create(data: RecordData) {
    const id = data.state.id;
    const net: Network = {
      workspace: data.workspace,
      online: [],
      api: (key) => {
        if (!key) return local;
        const p = peers.get(key);
        if (!p) throw Error("主机未连接 " + key);
        return p;
      },
    };
    const save = () => {
      if (closed) return;
      data.revision++;
      const path = join(root, id + ".json");
      writeFileSync(path + ".tmp", JSON.stringify(data), { mode: 0o600 });
      renameSync(path + ".tmp", path);
    };
    const ctl = new Controller(data.state, net, save);
    const check = guard(),
      meter = localMeter();
    net.beforeDispatch = (key, model) => check(ctl.s, key, model, net.api(key), save);
    let running = false;
    async function connect() {
      const targets = new Set(
        [...ctl.s.team, ...ctl.s.sessions].map((x) => x.server).filter(Boolean),
      );
      if (ctl.s.team.some((m) => m.auto)) {
        net.online = (await local.hosts.list()).hosts.flatMap((h) =>
          h.status === "online" && h.serverId ? [h.serverId] : [],
        );
        for (const key of net.online) targets.add(key);
      }
      await Promise.all(
        [...targets].map(async (key) => {
          if (peers.has(key)) return;
          const p = await local.hosts.client(key).catch(() => null);
          if (!p) return;
          if (closed || peers.has(key)) await p.dispose();
          else peers.set(key, p);
        }),
      );
    }
    async function pulse() {
      if (!local || running || closed || ctl.s.phase === "closed") return;
      if (
        ctl.s.phase === "discussion" &&
        !ctl.s.support.length &&
        Date.now() > ctl.s.started + Number(ctl.s.minutes) * 60000
      )
        return;
      running = true;
      try {
        if (!ctl.s.hold && ctl.s.phase !== "discussion") await connect();
        if (ctl.s.phase === "discussion" && ctl.s.support.length) await connect();
        if (closed) return;
        if (
          ctl.s.hold === "error" &&
          /offline|connection (lost|closed)|disconnected|ECONNRESET|主机未连接|socket closed|network error/i.test(
            ctl.s.notice,
          ) &&
          !ctl.s.checks.some((x) => x.startsWith("运行 ")) &&
          !ctl.s.jobs.concat(ctl.s.support).some((j) => j.status === "sending")
        ) {
          const retry = (data.retry ??= { count: 0, after: Date.now() + 15000 });
          if (retry.count < 3 && Date.now() >= retry.after) {
            retry.count++;
            retry.after = Date.now() + 15000 * 2 ** retry.count;
            await connect();
            ctl.resume();
            save();
          }
        }
        if (!ctl.s.hold && ctl.s.phase !== "discussion") await meter(ctl.s, local, save);
        if (closed) return;
        const previous = ctl.s.reports.length;
        await ctl.tick();
        if (!closed && ctl.s.reports.length !== previous) await meter(ctl.s, local, save, true);
        if (!closed) await watch(server, ctl, data.meta, data.requester, save);
      } catch (e) {
        if (!closed && !ctl.s.hold) {
          ctl.s.hold = "error";
          ctl.s.notice = String(e);
          save();
        }
        console.error("Legion", id, String(e));
      } finally {
        running = false;
      }
    }
    return { ctl, data, save, pulse, connect, busy: () => running || ctl.busy || ctl.stopping };
  }
  const runs = new Map<string, ReturnType<typeof create>>();
  for (const file of readdirSync(root).filter((x) => /^[a-z0-9-]+\.json$/.test(x))) {
    try {
      const d: RecordData = JSON.parse(readFileSync(join(root, file), "utf8"));
      d.state = campaign.parse(d.state);
      if (file !== d.state.id + ".json") throw Error("bad id");
      runs.set(d.state.id, create(d));
    } catch (e) {
      console.error("Legion 快照读取失败", file, String(e));
    }
  }
  function add(state: State, workspace: string, requester = "") {
    if (!/^[a-z0-9-]{3,80}$/.test(state.id) || runs.has(state.id) || state.phase === "draft")
      throw Error("无效或重复任务");
    const run = create({ state, workspace, requester, revision: 0, meta: {} });
    run.save();
    runs.set(state.id, run);
    return run;
  }
  function owned(id: string, requester: string) {
    const run = runs.get(id);
    if (!requester || run?.data.requester !== requester) throw Error("无法访问该任务");
    return run;
  }
  registerTools(server, {
    async start(s, requester, api) {
      bind(api);
      const run = add(s, s.team.find((m) => m.key === "lead")!.workspace, requester);
      void run.pulse();
      return s.id;
    },
    async status(id, requester) {
      return structuredClone(owned(id, requester).ctl.s);
    },
    async stop(id, requester) {
      const run = owned(id, requester);
      await run.connect();
      await run.ctl.stop();
    },
  });
  function authorize(ctx: unknown) {
    const auth = ctx as { account?: { permissions: string[] }; origin?: { agentId?: string } };
    if (
      (auth.account && !auth.account.permissions.includes("daemon.manage")) ||
      auth.origin?.agentId
    )
      throw Error("后台调度需要主机管理权限");
  }
  server.handle(listing, async ({ workspace }, ctx) => {
    authorize(ctx);
    bind(ctx.paseo);
    if (!workspace) {
      console.log("Legion 后台连接已恢复");
      return [];
    }
    return [...runs.values()]
      .filter((r) => r.data.workspace === workspace && r.ctl.s.phase !== "closed")
      .map((r) => ({ id: r.ctl.s.id, task: r.ctl.s.task }))
      .reverse();
  });
  server.handle(sync, async (input, ctx) => {
    authorize(ctx);
    bind(ctx.paseo);
    let run = runs.get(input.id);
    let conflict = false;
    if (input.state && input.state.id !== input.id) throw Error("任务 ID 不匹配");
    if (!run) {
      if (!input.state || input.revision !== -1) throw Error("找不到后台任务");
      run = add(input.state, input.workspace);
    } else {
      if (run.data.workspace !== input.workspace) throw Error("任务来源不匹配");
      if (input.action === "stop") {
        await run.connect();
        await run.ctl.stop();
      } else if (input.state || input.action === "member") {
        if (input.revision !== run.data.revision || run.busy()) conflict = true;
        else if (input.action === "member" && input.key) {
          await run.ctl.changeMember(input.key, input.model);
        } else if (input.state) {
          run.ctl.s = run.data.state = input.state;
          run.save();
        }
      }
    }
    const revision = run.data.revision;
    return {
      revision,
      conflict,
      busy: run.busy(),
      ...(revision === input.revision && !conflict ? {} : { state: structuredClone(run.ctl.s) }),
    };
  });
  let attempts = 0;
  const tick = () => {
    if (!local && attempts++ < 8 && [...runs.values()].some((r) => r.ctl.s.phase !== "closed")) {
      try {
        wake(root);
      } catch (e) {
        console.warn("Legion 等待 daemon 连接", String(e));
      }
    }
    for (const run of runs.values()) void run.pulse();
  };
  const timer = setInterval(tick, 3500);
  return () => {
    closed = true;
    clearInterval(timer);
    for (const r of runs.values()) r.ctl.dispose();
    for (const p of peers.values()) void p.dispose();
  };
}
