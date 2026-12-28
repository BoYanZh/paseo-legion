import type { PluginServerContext } from "@getpaseo/plugin/server";
import { background } from "./server/background";
import { field, ticket, launches, type Launch } from "./shared/native";
import { leadRules } from "./shared/campaign";
export default function contribute(server: PluginServerContext) {
  const dispose = background(server);
  const listeners = new Map<string, (e: Launch) => Promise<void>>();
  server.handle(launches, ({ id }, { push }) => {
    const send = async (e: Launch) => {
      await push(e);
    };
    listeners.set(id, send);
    return () => {
      if (listeners.get(id) === send) listeners.delete(id);
    };
  });
  server.addHook("agent.create.before", async ({ request }) => {
    const t = ticket.safeParse(request.metadata?.[field]);
    if (!t.success) return request;
    if (!listeners.has(t.data.id))
      throw Error("Legion 未连接。请重新选择军团模式，或切回普通聊天。");
    const role = [
      request.config.systemPrompt,
      leadRules,
      "你只负责协调，不直接改文件、运行命令或派生代理。首次收到用户任务只简短确认收到并等待小队报告，不输出指令。后续收到调度器要求时严格按其格式制定计划或汇总。",
    ]
      .filter(Boolean)
      .join("\n");
    return { ...request, config: { ...request.config, systemPrompt: role } };
  });
  server.addHook("agent.turn.before", async ({ agent }) => {
    const t = ticket.safeParse(agent.metadata?.[field]);
    if (!t.success || !agent.workspaceId) return;
    const send = listeners.get(t.data.id);
    if (send) await send({ ...t.data, agent: agent.id, workspace: agent.workspaceId });
  });
  return () => {
    dispose();
    listeners.clear();
  };
}
