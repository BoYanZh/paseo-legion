import React, { useEffect } from "react";
import { useComposer, type PluginClientContext } from "@getpaseo/plugin/client";
import { Select, useToast } from "@getpaseo/plugin/client/ui";
import { ticket, field, launches, type Launch } from "../shared/native";
import { fresh, begin, formations, type State } from "../shared/campaign";

export class NativeLaunch {
  private channels = new Map<string, ReturnType<PluginClientContext["subscribe"]>>();
  private drafts = new Map<string, State>();
  private disposed = false;
  constructor(private client: PluginClientContext) {}
  listen(id: string, fail: (message: string) => void) {
    const existing = this.channels.get(id);
    if (existing) return existing.ready;
    const channel = this.client.subscribe(launches, { id }, (event) => {
      if (event.id !== id || !this.channels.has(id)) return;
      this.cancel(id);
      void this.attach(event).catch((e) => fail("军团未启动：" + String(e)));
    });
    this.channels.set(id, channel);
    return channel.ready.catch((e) => {
      this.cancel(id);
      throw e;
    });
  }
  cancel(id: string) {
    const sub = this.channels.get(id);
    this.channels.delete(id);
    sub?.();
  }
  private async attach(e: Launch) {
    const agent = this.client.paseo.agents.ref(e.agent);
    for (let i = 0; i < 45 && !this.disposed; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      if (this.disposed) return;
      const a = (await agent.refresh())?.agent;
      if (!a || a.workspaceId !== e.workspace) continue;
      if (!this.drafts.has(e.workspace)) {
        const page = await agent.timeline.refetch({
          direction: "tail",
          limit: 60,
          wholeTurns: true,
        });
        const input = page.entries.find((x) => x.item.type === "user_message")?.item;
        if (input?.type !== "user_message") continue;
        const s = fresh(e.workspace);
        s.task = input.text.trim();
        s.mode = e.mode === "research" ? "research" : "code";
        if (e.mode !== "research") s.formation = e.mode;
        s.codexMode =
          a.currentModeId === "full-access" || a.currentModeId === "auto-review"
            ? a.currentModeId
            : "auto";
        const provider =
          a.model && !a.provider.includes("/") ? a.provider + "/" + a.model : a.provider;
        for (const m of s.team) m.model = provider;
        if (!s.task) throw Error("请提供文字任务，附件仅对指挥官可见");
        begin(s);
        s.sessions.push({
          key: "lead",
          agent: e.agent,
          workspace: e.workspace,
          server: "",
          cwd: a.cwd,
          branch: "",
          cost: null,
          creating: false,
        });
        this.drafts.set(e.workspace, s);
      }
      if (this.disposed) return;
      try {
        this.client.openPanel("legion", { workspaceId: e.workspace, location: "workspace" });
        return;
      } catch (error) {
        if (!String(error).includes("context is unavailable")) throw error;
      }
    }
    throw Error("未收到首条消息或工作区尚未就绪");
  }
  initial(workspace: string) {
    return this.drafts.get(workspace);
  }
  mounted(workspace: string) {
    this.drafts.delete(workspace);
  }
  dispose() {
    this.disposed = true;
    for (const id of this.channels.keys()) this.cancel(id);
    this.drafts.clear();
  }
}
const options = [
  { label: "Legion · Off", value: "chat", description: "单人聊天" },
  { label: "Legion · 调查", value: "research", description: "只查不改" },
  ...Object.entries(formations).map(([value, label]) => ({
    value,
    label: "Legion · " + label,
    description: (
      { relay: "逐步做逐步审", pincer: "并行分工", race: "多版择优", cover: "一写一审" } as Record<
        string,
        string
      >
    )[value],
  })),
  { value: "settings", label: "高级设置", description: "小队与预算" },
];
export function NativeSelector({
  launch,
  bridge,
}: {
  launch: NativeLaunch;
  bridge?: import("./launch").SetupBridge;
}) {
  const composer = useComposer(),
    toast = useToast();
  const selected = ticket.safeParse(composer.agent.metadata[field]).data;
  const active = composer.context === "new-workspace";
  const id = active ? selected?.id : undefined;
  useEffect(() => {
    if (id) void launch.listen(id, (m) => toast.error(m)).catch((e) => toast.error(String(e)));
  }, [id, launch]);
  if (!active) return null;
  return (
    <Select
      title="Legion"
      icon={"Swords"}
      value={selected?.mode ?? "chat"}
      options={options}
      onValueChange={async ({ value }) => {
        if (value === "settings") {
          if (!bridge?.open) throw Error("请先选择主机和项目");
          return bridge.open();
        }
        const next =
          value === "chat"
            ? null
            : {
                id: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2),
                mode: value,
              };
        if (next) await launch.listen(next.id, (m) => toast.error(m));
        try {
          await composer.setMetadata({ [field]: next });
        } catch (e) {
          if (next) launch.cancel(next.id);
          throw e;
        }
        if (selected) launch.cancel(selected.id);
      }}
    />
  );
}
