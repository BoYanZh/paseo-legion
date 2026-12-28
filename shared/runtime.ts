import { candidates, choose } from "./placement";
import type { PaseoApi } from "@getpaseo/client";
import { createIdleAgent, sendOnce, readCompletedTurn } from "./transport";
import { createLegionWorktree, runAcceptanceCommand } from "./isolation";
import { estimateTurnCostUsd } from "./cost";
import {
  type State,
  type Job,
  type Session,
  member,
  prompt,
  log,
  advance,
  directive,
  rework,
  victory,
  job,
  leadRules,
  summary,
  type Key,
} from "../shared/campaign";

export type Network = {
  api: (server: string) => PaseoApi;
  online: string[];
  workspace: string;
  beforeDispatch?: (server: string, model: string) => Promise<void>;
};
export function spent(s: State) {
  return s.sessions.reduce((a, t) => a + (t.cost ?? 0), 0);
}
export function boundary(s: State) {
  if (
    ![s.minutes, s.budget, s.limit].every((v) => Number.isFinite(+v) && +v > 0) ||
    !Number.isSafeInteger(+s.limit)
  )
    return "请修正预算、时限和轮次上限";
  if (Date.now() >= s.started + Number(s.minutes) * 60000) return "已达时限";
  if (spent(s) >= Number(s.budget)) return "已达已知预算";
  return "";
}
export class Controller {
  busy = false;
  stopping = false;
  disposed = false;
  abort?: AbortController;
  constructor(
    public s: State,
    public net: Network,
    public save: () => void,
  ) {}
  private allowed() {
    return !this.disposed && !this.s.hold && !boundary(this.s);
  }
  private async ensure(j: Job) {
    const { s, net } = this,
      m = member(s, j.who);
    let t = s.sessions.find((x) => x.key === j.target);
    if (t?.agent) return t;
    if (!t) {
      let server = m.server,
        workspace = m.workspace,
        branch = "",
        cwd = "";
      if (j.target.startsWith("review-")) {
        const owner = s.sessions.find((x) => x.key === j.target.slice(7));
        if (!owner?.branch) throw Error("找不到待审查的隔离工作区");
        ({ server, workspace, branch, cwd } = owner);
      } else if (m.auto && j.who !== "lead") {
        const selected = choose(s, await candidates(net, m.model.trim()));
        server = selected.server;
        workspace = selected.workspace;
        log(s, m.name + " 选择 " + (server || "本机") + " · " + selected.details);
      }
      if (!this.allowed()) return;
      t = {
        key: j.target,
        server,
        workspace,
        branch,
        cwd,
        agent: "",
        cost: null,
        creating: true,
      };
      s.sessions.push(t);
      this.save();
    }
    const api = net.api(t.server),
      key = "legion-" + s.id + "-" + j.target + (t.revision ? "-v" + t.revision : "");
    if ((j.who === "a" || j.who === "b") && !t.branch) {
      if (s.mode !== "code" || !s.rounds.length) throw Error("尚未批准写入");
      const tree = await createLegionWorktree(api, t.workspace, {
        title: key,
        branchName: key,
        operationKey: key + "-tree",
      });
      t.workspace = tree.id;
      t.branch = tree.branch;
      t.cwd = tree.cwd;
      this.save();
    }
    if (!this.allowed()) return;
    t.agent = await createIdleAgent(api, t.workspace, {
      provider: m.model.trim(),
      codexMode: s.codexMode,
      title: "军团 · " + m.name + " · " + s.task.slice(0, 36),
      idempotencyKey: key,
      ...(j.who === "lead"
        ? {
            systemPrompt: [leadRules, "只读协调，不直接修改文件。", s.task, s.rules].join("\n"),
          }
        : {}),
    });
    t.creating = false;
    this.save();
    return t;
  }
  async changeMember(key: Key, model?: string) {
    const s = this.s;
    if (
      this.busy ||
      this.stopping ||
      this.disposed ||
      s.phase === "closed" ||
      s.phase === "draft" ||
      s.phase === "check"
    )
      throw Error("请等待当前请求或验收结束");
    if (model !== undefined && !model.trim()) throw Error("请指定替换模型");
    const own = (target: string) =>
      target === key || (key === "reviewer" && target.startsWith("review-"));
    const affected = s.sessions.filter((t) => own(t.key) && t.agent);
    const previous = s.hold;
    if (!previous) s.hold = "paused";
    this.busy = true;
    this.save();
    try {
      // Never start a second writer if cancellation of the first is uncertain.
      const results = await Promise.allSettled(affected.map((t) => this.interrupt(t)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
      if (this.disposed) return;
      for (const t of affected) {
        s.sessions.push({ ...t, key: "retired-" + t.key + "-" + ++s.seq });
        Object.assign(t, {
          agent: "",
          cost: null,
          revision: (t.revision ?? 0) + 1,
          creating: false,
        });
      }
      for (const j of [...s.jobs, ...s.support].filter(
        (x) => own(x.target) && x.status !== "done",
      )) {
        j.status = "new";
        j.message = "legion-" + s.id + "-" + ++s.seq;
        delete j.permission;
        delete j.question;
      }
      s.withdrawn = s.withdrawn.filter((k) => k !== key);
      if (model) {
        member(s, key).model = model.trim();
        log(s, key + " 已替换，保留原工作区");
      } else {
        s.withdrawn.push(key);
        log(s, key + " 已撤回，待补位");
      }
      s.notice = s.withdrawn.length
        ? "以下岗位需补位：" + s.withdrawn.join("、")
        : "成员已替换，请确认后恢复调度";
    } catch (e) {
      s.notice = "撤回未确认，请核对会话。" + String(e);
      throw e;
    } finally {
      this.busy = false;
      this.save();
    }
  }
  private async run(j: Job) {
    if (j.question) return;
    const t = await this.ensure(j);
    if (!t || !this.allowed()) return;
    const api = this.net.api(t.server);
    if (j.status === "new") {
      if (t.branch) {
        const current = await api.workspaces.ref(t.workspace).refresh();
        if (current?.workspaceDirectory !== t.cwd || current.branch !== t.branch)
          throw Error("工作树已变化，拒绝派遣 " + t.key);
        if (!this.allowed()) return;
      }
      await this.net.beforeDispatch?.(t.server, member(this.s, j.who).model);
      if (!this.allowed()) return;
      j.status = "sending";
      this.save();
      await sendOnce(api, t.agent, prompt(this.s, j), j.message);
      j.status = "waiting";
      this.save();
      if (this.s.hold === "stopped") {
        try {
          await this.interrupt(t);
        } catch (e) {
          this.s.notice += " · " + t.key + " 迟到派遣未确认停止 " + String(e);
          this.save();
        }
      }
      return;
    }
    const turn = await readCompletedTurn(api, t.agent, j.message, j.status === "waiting");
    if (this.disposed || this.s.hold === "stopped") return;
    if (turn.usageKnown && turn.costUsd !== null) {
      t.actualCostUsd = Math.max(t.actualCostUsd ?? 0, turn.costUsd);
      t.cost = t.actualCostUsd;
    }
    if (turn.status === "idle" && turn.text && turn.usage) {
      const turnId = turn.turnId ?? turn.messageId ?? j.message;
      const estimate = estimateTurnCostUsd(turn.usage, member(this.s, j.who).model, this.s.pricing);
      if (estimate && !(t.estimatedTurnIds ?? []).includes(turnId)) {
        t.estimatedTurnIds = [...(t.estimatedTurnIds ?? []), turnId];
        t.estimatedCostUsd = (t.estimatedCostUsd ?? 0) + estimate.costUsd;
        t.estimatedTokens = (t.estimatedTokens ?? 0) + estimate.tokens;
        if (t.actualCostUsd === undefined)
          t.cost = Math.max(t.estimatedCostUsd, t.rolloutCostUsd ?? 0);
        this.save();
      }
    }
    if (j.permission && turn.status !== "permission") {
      delete j.permission;
      this.save();
    }
    if (
      turn.status === "idle" &&
      !turn.text &&
      j.status === "waiting" &&
      this.s.stall &&
      !j.nudged &&
      this.allowed()
    ) {
      await this.net.beforeDispatch?.(t.server, member(this.s, j.who).model);
      if (!this.allowed()) return;
      j.nudged = true;
      j.message = "legion-" + this.s.id + "-" + ++this.s.seq;
      j.status = "sending";
      log(this.s, j.target + " 空闲且没有报告，已请求补交一次");
      this.save();
      await sendOnce(
        api,
        t.agent,
        "只汇报上一步已有的结果，沿用原输出格式。不要重复执行任务、修改文件或运行命令。若未完成请说明阻塞原因。",
        j.message,
      );
      j.status = "waiting";
      this.save();
      return;
    }
    if (turn.status === "idle" && turn.text) {
      const ask = /^LEGION_ASK:\s*(.+)$/s.exec(turn.text.trim());
      if (ask) {
        j.question = ask[1].slice(0, 2000);
        log(this.s, j.target + " 需要答复");
        this.save();
        return;
      }
      if (j.extra) {
        j.text += "\n追加命令：" + j.extra;
        delete j.extra;
        j.status = "new";
        j.message = "legion-" + this.s.id + "-" + ++this.s.seq;
        log(this.s, j.target + " 收到追加命令");
        this.save();
        return;
      }
      j.status = "done";
      j.result = turn.text.slice(-12000);
      j.turn = turn.turnId ?? turn.messageId ?? j.message;
      log(this.s, j.target + " 已报告");
      this.save();
    } else if (["missing", "error", "closed"].includes(turn.status))
      throw Error(j.target + " 会话异常 " + turn.status);
    else if (j.status === "sending" && turn.status === "idle")
      throw Error(j.target + " 发送结果未知，请核对会话后确认重发");
    else if (turn.status === "permission" && !j.permission) {
      j.permission = true;
      this.save();
    }
  }
  private async check() {
    const { s } = this;
    const owners = s.sessions.filter((x) => x.key === "a" || x.key === "b");
    if (!owners.length) throw Error("没有可验收的工兵工作区");
    for (const t of owners) {
      if (s.checked.includes(t.key)) continue;
      const commands = s.commands.split(/\r?\n/).filter((c) => c.trim());
      for (let i = 0; i < commands.length; i++) {
        const stamp = t.key + " #" + i + " " + commands[i];
        if (s.checks.includes("通过 " + stamp)) continue;
        if (s.checks.includes("运行 " + stamp)) throw Error("验收结果未知，请核对终端后确认重试");
        if (!this.allowed()) return;
        s.checks.push("运行 " + stamp);
        this.save();
        const w = this.net.api(t.server).workspaces.ref(t.workspace);
        const snap = await w.refresh();
        if (w.directory !== t.cwd || snap?.branch !== t.branch)
          throw Error("隔离工作区路径已变化，拒绝验收");
        if (!this.allowed()) return;
        this.abort = new AbortController();
        const r = await runAcceptanceCommand(w, commands[i], {
          shell: member(s, t.key === "a" ? "a" : "b").shell ?? s.shell,
          timeoutMs: Math.min(600000, s.started + Number(s.minutes) * 60000 - Date.now()),
          signal: this.abort.signal,
        });
        if (this.disposed) return;
        s.checks = s.checks.filter((x) => x !== "运行 " + stamp);
        s.checks.push((r.passed ? "通过 " : "失败 ") + stamp);
        if (!this.allowed()) return;
        if (!r.passed) {
          if (r.aborted || r.timedOut) throw Error("验收中断或超时");
          s.reports.push(stamp + " 失败 " + r.output.slice(-1400));
          s.checks = s.checks.filter((x) => !x.startsWith("通过 " + t.key + " "));
          rework(s, t.key === "a" ? "a" : "b", s.reports.at(-1)!);
          return;
        }
        this.save();
      }
      s.checked.push(t.key);
    }
    s.reports.push(s.commands.trim() ? s.checks.join("\n") : "未配置验收命令，不计胜场");
    victory(s);
  }
  async tick() {
    const { s } = this;
    if (this.busy || this.disposed || s.hold || ["draft", "closed"].includes(s.phase)) return;
    if (boundary(s)) {
      await this.stop(boundary(s));
      return;
    }
    if (s.phase === "approval") return;
    if (
      !s.stall &&
      (s.jobs.length || s.support.length) &&
      Date.now() - (s.lastProgress || s.started) > 180000
    ) {
      s.stall = true;
      this.save();
    }
    this.busy = true;
    try {
      const lead = await this.ensure(job("lead", ""));
      if (!lead || !this.allowed()) return;
      if (s.phase === "discussion" && !s.support.length) {
        const r = await readCompletedTurn(this.net.api(lead.server), lead.agent);
        const token = r.turnId ?? r.messageId;
        if (!this.allowed() || !token || !r.text || s.seen.includes(token)) return;
        if (r.usageKnown) lead.cost = Math.max(lead.cost ?? 0, r.costUsd ?? 0);
        directive(s, r.text);
        s.seen.push(token);
        this.save();
        return;
      }
      if (s.phase === "check") {
        await this.check();
        this.save();
        return;
      }
      const results = await Promise.allSettled(
        [...s.jobs, ...s.support].filter((j) => j.status !== "done").map((j) => this.run(j)),
      );
      if (!this.allowed()) {
        if (!this.disposed && !s.hold && boundary(s)) await this.stop(boundary(s));
        return;
      }
      for (const r of results) if (r.status === "rejected") throw r.reason;
      if (s.support.length) {
        if (
          !s.support.every((j) => j.status === "done") ||
          (s.phase === "summary" && s.jobs.some((j) => j.status !== "done"))
        )
          return;
        s.reports.push(...s.support.map((j) => j.target + " 增援报告 " + j.result.slice(-6000)));
        s.support = [];
        if (s.phase === "summary") {
          for (const j of s.jobs) {
            s.seen.push(j.turn);
            s.reports.push("指挥官先前结论 " + j.result.slice(-4000));
          }
        }
        if (
          s.phase === "discussion" ||
          (s.phase === "summary" && s.jobs.every((j) => j.status === "done"))
        ) {
          summary(s);
          this.save();
          return;
        }
        this.save();
      }
      if (s.jobs.every((j) => j.status === "done")) {
        s.notice = "";
        advance(s);
        this.save();
      }
    } catch (e) {
      if (!this.disposed && !s.hold) {
        s.hold = "error";
        s.notice = String(e);
        log(s, s.notice);
        this.save();
      }
    } finally {
      this.busy = false;
    }
  }
  private async interrupt(t: Session) {
    const a = this.net.api(t.server).agents.ref(t.agent);
    let state = await a.refresh();
    if (!state) throw Error("无法读取会话 " + t.key);
    let queueFailure: unknown;
    try {
      for (const j of [...this.s.jobs, ...this.s.support].filter(
        (j) => j.target === t.key && j.status !== "done",
      )) {
        if ((await a.queue.list()).items.some((x) => x.id === j.message))
          await a.queue.withdraw(j.message);
      }
    } catch (e) {
      queueFailure = e;
    }
    if (state.agent.status === "idle" && !state.agent.activeTurn)
      state = (await a.refresh()) ?? state;
    if (state.agent.status !== "idle" || state.agent.activeTurn) {
      const result = await a.reload();
      if (!result || result.agent.activeTurn || result.agent.status === "running")
        throw Error(t.key + " 未确认停止");
    }
    if (queueFailure) throw queueFailure;
  }
  async stop(reason = "用户停止") {
    if (this.stopping || this.s.phase === "closed" || this.disposed) return;
    this.stopping = true;
    const { s } = this;
    s.hold = "stopped";
    s.notice = reason + "，正在确认";
    this.abort?.abort();
    log(s, s.notice);
    this.save();
    try {
      const stopped = await Promise.allSettled(
        s.sessions
          .filter((t) => t.agent && !t.key.startsWith("retired-"))
          .map((t) => this.interrupt(t)),
      );
      const failed = stopped.filter((r) => r.status === "rejected");
      s.notice =
        reason +
        (failed.length
          ? "，未确认停止 " + failed.map((x) => String(x.reason)).join("、")
          : "，已停止调度");
    } finally {
      this.stopping = false;
      this.save();
    }
  }
  resume(retry = false) {
    const { s } = this;
    if (this.busy || this.stopping || boundary(s)) throw Error(boundary(s) || "请等待当前请求结束");
    if (s.withdrawn.length) throw Error("请先补位：" + s.withdrawn.join("、"));
    if (s.phase === "closed") throw Error("已收兵");
    if (retry) {
      for (const j of [...s.jobs, ...s.support])
        if (j.status !== "done" && j.status !== "new") {
          if (s.hold === "stopped") j.message = "legion-" + s.id + "-" + ++s.seq;
          j.status = "new";
        }
      s.checks = s.checks.filter((x) => !x.startsWith("运行 "));
    }
    s.hold = "";
    s.notice = "";
    log(s, "恢复调度");
    this.save();
  }
  dispose() {
    this.disposed = true;
    this.abort?.abort();
  }
}
