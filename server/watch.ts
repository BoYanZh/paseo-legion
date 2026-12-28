import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { State } from "../shared/campaign";

/** Persist this small cursor beside the campaign state. Notification sends are idempotent by key. */
export type WatchMeta = {
  campaign?: string;
  sent?: string[];
  retryAfter?: Record<string, number>;
  lastProgress?: number;
};

type Control = { s: State };
const STALL_MS = 180_000;
const RETRY_MS = 30_000;

/** Notify once for meaningful campaign state changes. This observer never resends agent work. */
export async function watch(
  server: PluginServerContext,
  ctl: Control,
  meta: WatchMeta,
  requester: string,
  save: () => void,
): Promise<void> {
  const s = ctl.s;
  const campaign = `${s.id}:${s.started}`;
  if (meta.campaign !== campaign) {
    meta.campaign = campaign;
    meta.sent = [];
    meta.retryAfter = {};
    meta.lastProgress = s.lastProgress;
    save();
  }

  // A new report is sufficient recovery. Never re-send a `sending` job here: after a daemon
  // restart its delivery outcome may be unknown, and a second send could cost the user twice.
  if (meta.lastProgress !== s.lastProgress) {
    meta.lastProgress = s.lastProgress;
    save();
  }
  const pending = [...s.jobs, ...s.support].some((job) => job.status !== "done");
  if (!s.stall && pending && !s.hold && Date.now() - (s.lastProgress || s.started) > STALL_MS) {
    s.stall = true;
    save();
  }

  const events: Array<{ id: string; title: string; body: string; agent?: string }> = [];
  if (s.stall) {
    events.push({
      id: `stall:${s.lastProgress || s.started}`,
      title: "Legion 长时间没有进展",
      body: "三分钟没有新进展。请查看成员会话；为避免重复计费，插件不会自动重发任务。",
    });
  }
  if (s.phase === "approval") {
    events.push({
      id: `approval:${s.seq}`,
      title: "Legion 等待出征确认",
      body: `作战简报已准备好：${s.task.slice(0, 240)}`,
    });
  }
  for (const job of [...s.jobs, ...s.support]) {
    const session = s.sessions.find((item) => item.key === job.target);
    if (job.permission) {
      events.push({
        id: `permission:${job.message}`,
        title: "Legion 成员等待权限",
        body: `${job.target} 的会话需要批准操作。`,
        agent: session?.agent,
      });
    }
    if (job.question) {
      events.push({
        id: `question:${job.message}`,
        title: "Legion 等待你的答复",
        body: `${job.target}：${job.question.slice(0, 420)}`,
        agent: session?.agent,
      });
    }
  }
  if (s.hold === "paused" && s.notice.startsWith("Codex 额度保护"))
    events.push({ id: "quota:" + s.notice, title: "Legion 已暂停派单", body: s.notice });
  if (s.hold === "error") {
    events.push({
      id: `failure:${s.log[0] || s.notice}`,
      title: "Legion 遇到错误",
      body: s.notice.slice(0, 480) || "调度遇到错误，已暂停。",
    });
  }
  if (s.hold === "stopped" && !s.notice.includes("正在确认")) {
    events.push({
      id: `stopped:${s.notice || s.lastProgress || s.started}`,
      title: "Legion 已停止",
      body: s.notice.slice(0, 480) || "小队已停止。",
    });
  }
  if (s.phase === "discussion" && !s.hold) {
    events.push({
      id: `complete:${s.started}`,
      title: s.won ? "Legion 任务完成" : "Legion 调查完成",
      body: (s.reports.at(-1) || s.task).slice(0, 480),
    });
  }

  const sent = (meta.sent ??= []);
  const retryAfter = (meta.retryAfter ??= {});
  for (const event of events) {
    if (sent.includes(event.id) || (retryAfter[event.id] ?? 0) > Date.now()) continue;
    const lead = s.sessions.find((item) => item.key === "lead");
    const agent = event.agent || requester || lead?.agent;
    try {
      const result = await server.notifications.send({
        title: event.title,
        body: event.body,
        key: `legion:${campaign}:${event.id}`,
        ...(agent
          ? { open: { type: "agent" as const, agentId: agent } }
          : lead
            ? { open: { type: "workspace" as const, workspaceId: lead.workspace } }
            : {}),
      });
      if (result.status === "rate_limited") {
        retryAfter[event.id] = Date.now() + RETRY_MS;
      } else {
        sent.push(event.id);
        delete retryAfter[event.id];
      }
      if (sent.length > 100) sent.splice(0, sent.length - 100);
      save();
    } catch {
      retryAfter[event.id] = Date.now() + RETRY_MS;
      save();
    }
  }
}
