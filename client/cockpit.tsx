import { tips } from "./tips";
import React, { useEffect, useState } from "react";
import { Text, Pressable, View } from "react-native";
import { AgentChat, Icon, SettingsSelect, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  getPaseoClient,
  usePaseo,
  useHosts,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import type { CampaignScheduler } from "./scheduler";
import { spent } from "./runtime";
import {
  type State,
  orders,
  answer,
  debrief,
  type Session,
  begin,
  approve,
  briefing,
  roles,
  formations,
  fresh,
  log,
} from "../shared/campaign";

import { BattleMap } from "./battle-map";
import { rank, abilities, slotsForWins } from "../shared/ranks";
const phaseNames = {
  draft: "准备",
  scout: "调查中",
  plan: "拟定简报",
  approval: "待确认",
  work: "实施中",
  review: "审查中",
  check: "验收中",
  summary: "汇总中",
  discussion: "可追问",
  follow: "追加调查",
  closed: "已收兵",
};
const states = {
  new: "待派",
  sending: "发送中",
  waiting: "等待报告",
  done: "已报告",
};
const holds = { paused: "已暂停", stopped: "已停止调度", error: "需要处理" };
type Props = PluginWorkspacePanelProps & {
  scheduler: CampaignScheduler;
  initial: State;
  persist: (s: State) => void;
};
export function Cockpit({
  initial,
  scheduler,
  tab,
  persist,
  workspaceId,
  theme,
  host,
  navigation,
  layout,
}: Props) {
  const local = usePaseo(),
    hosts = useHosts();
  const [, render] = useState(0),
    [error, warn] = useState(""),
    [section, setSection] = useState(""),
    [expanded, expand] = useState(""),
    [view, switchView] = useState("chat"),
    [width, measure] = useState(0),
    [confirm, ask] = useState("");
  const [drafts, edit] = useState<Record<string, string>>({});
  const [editing, select] = useState("");
  const change = (key: string, v: string) => edit((old) => ({ ...old, [key]: v }));
  const [rawPlan, toggleRaw] = useState(false);
  const request = React.useRef(0);
  const [choices, list] = useState<{
    key: string;
    server: string;
    items: { id: string; label: string }[];
  } | null>(null);
  const net = {
    workspace: workspaceId,
    online: hosts
      .filter((h) => h.status === "online" && h.serverId !== host.id)
      .map((h) => h.serverId),
    api: (server: string) => (server ? getPaseoClient(server) : local),
  };
  const run = scheduler.get(workspaceId, tab.id, initial, net, persist);
  const ctl = run.ctl,
    s = ctl.s,
    draft = s.phase === "draft",
    c = theme.colors;
  useEffect(() => run.watch(() => render((n) => n + 1)), [run]);
  const [available, setAvailable] = useState<{ id: string; task: string }[]>([]);
  useEffect(() => {
    if (!draft) return;
    let live = true;
    void scheduler
      .list(workspaceId)
      .then((x) => {
        if (live) setAvailable(x);
      })
      .catch((e) => warn(String(e)));
    return () => {
      live = false;
    };
  }, [draft, workspaceId, scheduler]);
  function update(fn: () => void) {
    try {
      warn("");
      ask("");
      fn();
      ctl.save();
    } catch (e) {
      warn(String(e));
    }
  }
  function confirmAction(name: string, fn: () => void) {
    if (confirm !== name) {
      ask(name);
      return;
    }
    update(fn);
  }
  const fg = { color: c.foreground, fontSize: theme.fontSize?.base ?? 14 },
    muted = { color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 };
  const row = { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" } as const;
  const card = { gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.border };
  function button(label: string, fn: () => void, selected = false, disabled = false) {
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        accessibilityState={{ disabled, selected }}
        disabled={disabled}
        onPress={fn}
        style={({ pressed }) => ({
          alignSelf: "flex-start",
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 6,
          backgroundColor: selected ? c.accent : pressed ? c.border : c.surface2,
          opacity: disabled ? 0.45 : 1,
        })}
      >
        <Text
          style={{ ...fg, color: selected ? c.accentForeground : c.foreground, fontWeight: "500" }}
        >
          {confirm === label ? "确认 · " + label : label}
        </Text>
      </Pressable>
    );
  }
  function disclosure(id: string, title: string, detail: string, icon: string) {
    const isOpen = section === id;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: isOpen }}
        onPress={() => {
          request.current++;
          list(null);
          setSection(isOpen ? "" : id);
        }}
        style={{ ...row, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.border }}
      >
        <Icon name={icon} color={c.foregroundMuted} size={16} />
        <Text style={fg}>{title}</Text>
        <Text numberOfLines={1} style={{ ...muted, flex: 1, textAlign: "right" }}>
          {detail}
        </Text>
        <Icon name={isOpen ? "ChevronDown" : "ChevronRight"} color={c.foregroundMuted} size={15} />
      </Pressable>
    );
  }
  function field(
    label: string,
    value: string,
    change: (v: string) => void,
    multi = false,
    editable = true,
  ) {
    return (
      <View style={{ gap: 4, minWidth: 100, flexGrow: 1 }}>
        <Text style={muted}>{label}</Text>
        <TextInput
          accessibilityLabel={label}
          value={value}
          editable={editable}
          multiline={multi}
          autoCapitalize="none"
          onChangeText={change}
          style={{
            ...fg,
            backgroundColor: c.surface1,
            borderColor: c.border,
            borderWidth: 1,
            borderRadius: 6,
            padding: 10,
            minHeight: multi ? 74 : 38,
          }}
        />
      </View>
    );
  }
  function open(t: Session) {
    return navigation && t.agent
      ? button(
          t.key === "lead" ? "与指挥官对话" : "打开 " + t.key,
          () =>
            navigation.openAgent({
              agentId: t.agent,
              ...(t.server ? { serverId: t.server } : {}),
              focusHost: true,
            }),
          t.key === "lead",
        )
      : null;
  }
  const pending = [...s.jobs, ...s.support].filter((j) => j.question || j.permission);
  const lead = s.sessions.find((t) => t.key === "lead");
  const config = draft || !!s.hold;
  let plan: ReturnType<typeof briefing> | undefined;
  let conflicts: ReturnType<typeof briefing>["conflicts"] = [],
    invalid = "";
  if (s.phase === "approval") {
    try {
      plan = briefing(s);
      conflicts = plan.conflicts;
    } catch (e) {
      invalid = String(e);
    }
  }
  const live = !!lead?.agent && !draft && s.phase !== "closed" && !!AgentChat;
  const wide = width >= 850;
  const needsAction = !!pending.length || !!s.hold || s.phase === "approval" || !!error;
  const panelVisible = !live || wide || view === "team";
  const roster = s.team.filter((m) => !draft || s.mode === "code" || !["a", "b"].includes(m.key));
  return (
    <View
      style={{ flex: 1, backgroundColor: c.surface0 }}
      onLayout={(e) => measure(e.nativeEvent.layout.width)}
    >
      <View
        style={{
          ...row,
          borderBottomWidth: 1,
          borderColor: c.border,
          paddingVertical: 7,
          paddingHorizontal: 12,
        }}
      >
        <Icon name="Swords" size={16} color={c.foregroundMuted} />
        <Text style={{ ...fg, fontWeight: "600" }}>{draft ? "新战役" : phaseNames[s.phase]}</Text>
        <Text numberOfLines={1} style={{ ...muted, flex: 1 }}>
          {host.label} {s.hold && holds[s.hold]}
        </Text>
        {live && !wide && (
          <>
            {button("指挥官", () => switchView("chat"), view === "chat")}
            {button(
              needsAction ? "战况 · 待处理" : "战况",
              () => switchView("team"),
              view === "team",
            )}
          </>
        )}
        {lead && navigation && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="在新标签页打开指挥官"
            onPress={() => navigation.openAgent({ agentId: lead.agent, focusHost: true })}
          >
            <Icon name="ExternalLink" size={16} color={c.foregroundMuted} />
          </Pressable>
        )}
      </View>
      {live && !panelVisible && needsAction && (
        <Pressable
          onPress={() => switchView("team")}
          style={{ padding: 10, backgroundColor: c.surface1 }}
        >
          <Text style={{ ...fg, color: c.statusWarning }}>
            {error || s.notice || (s.phase === "approval" ? "作战简报待确认" : "有成员需要处理")} ·
            查看战况
          </Text>
        </Pressable>
      )}
      <View style={{ flex: 1, flexDirection: "row" }}>
        {live && (wide || !panelVisible) && (
          <View style={{ flex: 1, minWidth: 0 }}>
            <AgentChat key={lead.agent} agentId={lead.agent} hostId={lead.server || host.id} />
          </View>
        )}
        {panelVisible && (
          <ScrollView
            style={
              live && wide
                ? {
                    width: Math.min(430, Math.round(width * 0.4)),
                    flexGrow: 0,
                    borderLeftWidth: 1,
                    borderColor: c.border,
                  }
                : { flex: 1 }
            }
            contentContainerStyle={{
              width: "100%",
              maxWidth: live ? undefined : 760,
              alignSelf: "center",
              paddingHorizontal: layout.compact ? 12 : 20,
              paddingBottom: 32,
            }}
          >
            <View style={card}>
              {draft &&
                available.map((item) => (
                  <View key={item.id}>
                    {button(
                      "继续后台任务 · " + item.task.slice(0, 36),
                      () =>
                        void scheduler
                          .load(workspaceId, item.id)
                          .then((next) =>
                            update(() => {
                              ctl.s = next;
                            }),
                          )
                          .catch((e) => warn(String(e))),
                    )}
                  </View>
                ))}
              {draft ? (
                field("本次目标", s.task, (v) => update(() => (s.task = v)), true)
              ) : (
                <Text selectable style={fg}>
                  {s.task}
                </Text>
              )}
              {draft && (
                <>
                  <SettingsSelect
                    label="任务模式"
                    hint={
                      s.mode === "research"
                        ? tips.research
                        : "先看计划，确认后再让成员在独立分支上改代码。"
                    }
                    value={s.mode}
                    options={[
                      { label: "只读调查", value: "research" },
                      { label: "隔离开发", value: "code" },
                    ]}
                    onValueChange={(v) => update(() => (s.mode = v as State["mode"]))}
                  />
                  {s.mode === "code" && (
                    <SettingsSelect
                      label="队形"
                      hint={tips[s.formation]}
                      value={s.formation}
                      options={Object.entries(formations).map(([value, label]) => ({
                        value,
                        label,
                      }))}
                      onValueChange={(v) => update(() => (s.formation = v as State["formation"]))}
                    />
                  )}
                  <SettingsSelect
                    label="Codex 权限"
                    value={s.codexMode ?? "auto"}
                    options={[
                      { label: "Default", value: "auto" },
                      { label: "Auto review", value: "auto-review" },
                      { label: "Full access", value: "full-access" },
                    ]}
                    onValueChange={(v) => update(() => (s.codexMode = v as State["codexMode"]))}
                  />
                  <Text style={muted}>
                    {s.codexMode === "full-access"
                      ? "所有 Codex 成员（含远端）均无沙箱限制。"
                      : s.codexMode === "auto-review"
                        ? "Codex 自动审查权限请求，仍可能需要你确认。"
                        : "按 Codex 默认策略请求授权。"}
                    {s.mode === "code" ? "简报确认后才开始写入。" : "只读由提示词约束。"}
                    报告会回传给指挥官。
                  </Text>
                  <View style={{ ...row, justifyContent: "space-between" }}>
                    <Text style={muted}>
                      {roster.length} 人 · 预算 ${s.budget} · {s.minutes} 分钟
                    </Text>
                    {draft &&
                      button(
                        s.mode === "code" ? "出征 · 调查并制定简报" : "出征 · 调查并自动汇总",
                        () =>
                          update(() => {
                            if (choices) throw Error("请先选定工作区，或收起成员设置取消选择");
                            begin(s);
                            void ctl.tick();
                          }),
                        true,
                      )}
                  </View>
                </>
              )}
              {!draft && (
                <>
                  <Text style={fg}>
                    第 {Math.min(s.index + (s.phase === "review" ? 2 : 1), s.rounds.length) || 1} 轮
                    · 追加 {s.cycles}/{s.limit} · 费用合计 ${spent(s).toFixed(2)} / ${s.budget} ·{" "}
                    {s.minutes} 分钟
                  </Text>
                  <Text style={muted}>
                    其中 Token 估算 $
                    {s.sessions
                      .reduce(
                        (v, t) =>
                          v +
                          (t.actualCostUsd === undefined
                            ? Math.max(t.rolloutCostUsd ?? 0, t.estimatedCostUsd ?? 0)
                            : 0),
                        0,
                      )
                      .toFixed(3)}{" "}
                    · 仅供预算参考
                  </Text>
                  {Object.entries(s.quota ?? {}).map(([key, value]) => (
                    <Text key={key} style={muted}>
                      {hosts.find((h) => h.serverId === key)?.label ?? key} · Codex {value}
                    </Text>
                  ))}
                  {!!s.sessions.some((t) => t.cost === null) && (
                    <Text style={muted}>部分模型未报告费用，无法保证预算硬上限。</Text>
                  )}
                  {s.phase !== "closed" &&
                    (pending.length > 0 ||
                      s.stall ||
                      s.phase === "approval" ||
                      s.withdrawn.length > 0) && (
                      <View style={{ gap: 8 }}>
                        <Text style={{ ...fg, fontWeight: "700" }}>需要处理</Text>
                        {s.stall && (
                          <Text style={fg}>
                            超过三分钟没有新报告。请查看成员会话，调度器不会自动重派。
                          </Text>
                        )}
                        {s.phase === "approval" && (
                          <Text style={fg}>作战简报等待审批，尚未允许工兵写入。</Text>
                        )}
                        {s.withdrawn.length > 0 && (
                          <Text style={fg}>请在成员卡片补位 · {s.withdrawn.join("、")}</Text>
                        )}
                        {pending.map((j) => {
                          const t = s.sessions.find((x) => x.key === j.target);
                          return (
                            <View key={j.message} style={{ gap: 6 }}>
                              <Text selectable style={fg}>
                                {j.target} · {j.question || "等待宿主权限审批"}
                              </Text>
                              {t && open(t)}
                              {j.question && (
                                <>
                                  {field("答复 " + j.target, drafts[j.message] ?? "", (v) =>
                                    change(j.message, v),
                                  )}
                                  {button(
                                    "发送答复",
                                    () => update(() => answer(s, j, drafts[j.message] ?? "")),
                                    true,
                                    !!s.hold || !drafts[j.message]?.trim(),
                                  )}
                                </>
                              )}
                            </View>
                          );
                        })}
                      </View>
                    )}
                  {!!s.rounds.length && <BattleMap s={s} theme={theme} />}
                  {[...s.jobs, ...s.support].map((j) => (
                    <Text key={j.message} style={fg}>
                      {j.target} · {states[j.status]}
                    </Text>
                  ))}
                  {!!s.notice && (
                    <Text selectable style={fg}>
                      {s.notice}
                    </Text>
                  )}
                  {s.phase !== "closed" && (
                    <View style={row}>
                      {!s.hold
                        ? button("暂停", () =>
                            update(() => {
                              s.hold = "paused";
                              log(s, "暂停新派遣");
                            }),
                          )
                        : button("恢复调度", () => update(() => ctl.resume()), true)}
                      {s.phase === "discussion" &&
                        s.mode === "code" &&
                        button(
                          "复盘 · 重跑全部验收",
                          () =>
                            confirmAction("复盘 · 重跑全部验收", () => {
                              if (ctl.busy) throw Error("请等待当前请求结束");
                              debrief(s);
                            }),
                          false,
                          !!s.hold || !s.commands.trim() || !!s.support.length,
                        )}
                      {button("全队停止", () => void ctl.stop())}
                      {(s.hold === "error" || s.hold === "stopped") &&
                        button("重试未完成项", () =>
                          confirmAction("重试未完成项", () => ctl.resume(true)),
                        )}
                      {(s.hold === "stopped" ||
                        s.phase === "discussion" ||
                        s.phase === "approval") &&
                        button("收兵", () =>
                          confirmAction("收兵", () => {
                            if (ctl.busy || ctl.stopping) throw Error("等待当前请求结束");
                            if (s.support.length && s.hold !== "stopped")
                              throw Error("请先停止增援");
                            s.phase = "closed";
                            log(s, "收兵");
                          }),
                        )}
                    </View>
                  )}
                  {s.hold && (
                    <Text style={muted}>
                      恢复仅继续读取已发送任务。重试前核对会话和终端，重新执行可能重复计费。停止会重开正在运行的会话，离线主机需另行核实。
                    </Text>
                  )}
                  {s.phase === "closed" &&
                    button(
                      "保留记录并新建战役",
                      () =>
                        update(() => {
                          ctl.s = fresh(workspaceId, s);
                          edit({});
                          select("");
                          toggleRaw(false);
                          switchView("chat");
                          setSection("");
                          expand("");
                          list(null);
                        }),
                      true,
                    )}
                  {!live && !!s.reports.length && (
                    <Text selectable style={fg}>
                      {s.reports.at(-1)}
                    </Text>
                  )}
                </>
              )}
              {!!error && (
                <Text selectable style={fg}>
                  {error}
                </Text>
              )}
            </View>
            {s.phase === "approval" && (
              <View style={card}>
                <Text style={{ ...fg, fontWeight: "600" }}>作战简报</Text>
                {plan?.rounds.map((round, i) => (
                  <View key={round.id + i} style={{ gap: 6 }}>
                    <Text style={muted}>
                      {i + 1} · {round.title}
                    </Text>
                    {round.tasks.map((t, n) => (
                      <Text selectable key={n} style={fg}>
                        {s.team.find((m) => m.key === t.memberId)?.name ?? t.memberId} · {t.what}
                      </Text>
                    ))}
                  </View>
                ))}
                {plan?.estimate && (
                  <Text style={muted}>
                    预计 {plan.estimate.minutes ?? "—"} 分钟 · ${plan.estimate.cost ?? "—"}
                  </Text>
                )}
                {button(rawPlan ? "收起编辑器" : "编辑简报", () => toggleRaw(!rawPlan))}
                {(rawPlan || !!invalid) &&
                  field(
                    "JSON",
                    s.plan,
                    (v) =>
                      update(() => {
                        s.plan = v;
                        s.owners = {};
                      }),
                    true,
                  )}
                {invalid && <Text style={fg}>{invalid}</Text>}
                {conflicts.map((x) => (
                  <View key={x.id} style={row}>
                    <Text style={fg}>{x.path}</Text>
                    {x.memberIds.map((k) =>
                      button(
                        "交给 " + k,
                        () => update(() => (s.owners[x.id] = k)),
                        s.owners[x.id] === k,
                      ),
                    )}
                  </View>
                ))}
                <Text style={muted}>
                  确认后创建独立分支。各工兵分别验收，不自动合并。以下命令会在各自主机执行，请检查后批准。
                </Text>
                <Text selectable style={fg}>
                  {s.commands || "未设置验收命令，不计胜场"}
                </Text>
                {button(
                  "批准简报并执行",
                  () => update(() => approve(s)),
                  true,
                  !!invalid || !!s.hold,
                )}
              </View>
            )}
            {draft &&
              disclosure(
                "rules",
                "规则与验收",
                s.commands.trim() ? "已设置验收命令" : "预算、时限、命令",
                "SlidersHorizontal",
              )}
            {config && (!draft || section === "rules") && (
              <View style={card}>
                <Text style={{ ...fg, fontWeight: "700" }}>常备命令</Text>
                {field("规则", s.rules, (v) => update(() => (s.rules = v)), true, draft)}
                <View style={row}>
                  {(["budget", "minutes", "limit"] as const).map((k, i) => (
                    <View key={k} style={{ flexGrow: 1 }}>
                      {field(["预算 USD", "总时限（分钟）", "追加轮次上限"][i], s[k], (v) =>
                        update(() => (s[k] = v)),
                      )}
                    </View>
                  ))}
                </View>
                <View style={row}>
                  {field("Codex 5h 保留 %", s.reserve5, (v) => update(() => (s.reserve5 = v)))}
                  {field("Weekly 保留 %", s.reserveWeek, (v) => update(() => (s.reserveWeek = v)))}
                </View>
                <SettingsSelect
                  label="额度数据缺失或过期"
                  value={s.strictQuota ? "pause" : "warn"}
                  options={[
                    { value: "warn", label: "提示并继续" },
                    { value: "pause", label: "暂停派单" },
                  ]}
                  onValueChange={(v) => update(() => (s.strictQuota = v === "pause"))}
                />
                <Text style={muted}>
                  剩余额度到达保留比例时暂停新派单。填 0 关闭该项。费用按模型上报或标准 API
                  价格估算，可能漏计。
                </Text>
                {s.mode === "code" && (
                  <>
                    {field(
                      "验收命令，每行一条",
                      s.commands,
                      (v) => update(() => (s.commands = v)),
                      true,
                      draft,
                    )}
                    <View style={row}>
                      {(["powershell", "posix"] as const).map((k) =>
                        button(k, () => update(() => (s.shell = k)), s.shell === k, !draft),
                      )}
                    </View>
                  </>
                )}
              </View>
            )}
            {draft && disclosure("roster", "小队", roster.map((m) => m.name).join(" · "), "Users")}
            {(!draft || section === "roster") &&
              roster.map((m) => (
                <View key={m.key} style={card}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={"成员 " + m.key}
                    accessibilityState={{ expanded: expanded === m.key }}
                    onPress={() => {
                      request.current++;
                      list(null);
                      expand(expanded === m.key ? "" : m.key);
                    }}
                    style={row}
                  >
                    <Icon
                      name={
                        m.key === "lead"
                          ? "Crown"
                          : m.key === "scout"
                            ? "Search"
                            : m.key === "reviewer"
                              ? "Scan"
                              : "Code"
                      }
                      size={16}
                      color={c.foregroundMuted}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={{ ...fg, fontWeight: "600" }}>
                        {m.name}
                        {roles[m.key] !== m.name ? " · " + roles[m.key] : ""}
                      </Text>
                      <Text style={muted}>{tips[m.key]}</Text>
                      <Text numberOfLines={1} style={muted}>
                        {m.model} ·{" "}
                        {m.auto
                          ? "自动选机"
                          : hosts.find((h) => h.serverId === m.server)?.label || host.label}
                      </Text>
                    </View>
                    <Icon
                      name={expanded === m.key ? "ChevronDown" : "ChevronRight"}
                      color={c.foregroundMuted}
                      size={15}
                    />
                  </Pressable>
                  {expanded === m.key && (
                    <>
                      <Text style={muted}>
                        {rank(m.wins)} · {m.wins} 胜 · {m.lessons.length} 条经验
                      </Text>
                      {slotsForWins(m.wins) > 0 && (
                        <>
                          <Text style={muted}>
                            晋升能力 {m.skills.length}/{slotsForWins(m.wins)} · 随下次任务生效
                          </Text>
                          <View style={row}>
                            {Object.keys(abilities).map((k) =>
                              button(
                                k,
                                () =>
                                  update(() => {
                                    if (m.skills.includes(k))
                                      m.skills = m.skills.filter((x) => x !== k);
                                    else if (m.skills.length < slotsForWins(m.wins))
                                      m.skills.push(k);
                                  }),
                                m.skills.includes(k),
                                !m.skills.includes(k) && m.skills.length >= slotsForWins(m.wins),
                              ),
                            )}
                          </View>
                          {m.skills.map((k) => (
                            <Text key={k} style={muted}>
                              {abilities[k]}
                            </Text>
                          ))}
                        </>
                      )}
                      {!draft && s.phase !== "closed" && (
                        <>
                          <View style={row}>
                            {button(
                              editing === m.key ? "收起指令" : "成员指令",
                              () => select(editing === m.key ? "" : m.key),
                              editing === m.key,
                            )}
                            {s.withdrawn.includes(m.key) && <Text style={fg}>已撤回 · 请补位</Text>}
                          </View>
                          {editing === m.key && (
                            <>
                              {field(
                                "任务或追加要求",
                                drafts[m.key] ?? "",
                                (v) => change(m.key, v),
                                true,
                              )}
                              <View style={row}>
                                {button(
                                  "单独下令",
                                  () =>
                                    update(() => {
                                      if (ctl.busy) throw Error("请稍后再试");
                                      orders(s, m.key, drafts[m.key] ?? "");
                                      change(m.key, "");
                                    }),
                                  true,
                                  !!s.hold || !drafts[m.key]?.trim(),
                                )}
                                {button(
                                  "请求只读增援",
                                  () =>
                                    update(() => {
                                      if (ctl.busy) throw Error("请稍后再试");
                                      orders(
                                        s,
                                        m.key,
                                        m.name + " 需要协助：" + drafts[m.key],
                                        true,
                                      );
                                      change(m.key, "");
                                    }),
                                  false,
                                  !!s.hold || !drafts[m.key]?.trim(),
                                )}
                              </View>
                              <Text style={muted}>
                                换人或撤回会中断该岗位的会话并暂停调度。替换沿用原工作区，增援使用斥候配置。
                              </Text>
                              {field(
                                "替换模型 provider/model",
                                drafts["model-" + m.key] ?? m.model,
                                (v) => change("model-" + m.key, v),
                              )}
                              <View style={row}>
                                {button("替换并等待恢复", () =>
                                  confirmAction(
                                    "替换并等待恢复",
                                    () =>
                                      void ctl
                                        .changeMember(m.key, drafts["model-" + m.key] ?? m.model)
                                        .catch((e) => warn(String(e))),
                                  ),
                                )}
                                {!s.withdrawn.includes(m.key) &&
                                  button("撤回成员", () =>
                                    confirmAction(
                                      "撤回成员",
                                      () =>
                                        void ctl.changeMember(m.key).catch((e) => warn(String(e))),
                                    ),
                                  )}
                              </View>
                            </>
                          )}
                        </>
                      )}
                      {(draft || (s.hold && !s.sessions.some((t) => t.key === m.key))) && (
                        <>
                          {field("代号", m.name, (v) => update(() => (m.name = v)))}
                          {field("提供商 / 模型", m.model, (v) => update(() => (m.model = v)))}
                          {s.mode === "code" && (m.key === "a" || m.key === "b") && (
                            <View style={row}>
                              <Text style={muted}>远端验收终端</Text>
                              {(["powershell", "posix"] as const).map((k) =>
                                button(
                                  k,
                                  () => update(() => (m.shell = k)),
                                  (m.shell ?? s.shell) === k,
                                ),
                              )}
                              {button("跟随小队", () => update(() => delete m.shell), !m.shell)}
                            </View>
                          )}
                          {draft && (
                            <SettingsSelect
                              label="换岗"
                              value=""
                              options={[
                                { value: "", label: roles[m.key] },
                                ...s.team
                                  .filter((o) => o.key !== m.key)
                                  .map((o) => ({ value: o.key, label: "与" + o.name + "互换" })),
                              ]}
                              onValueChange={(value) =>
                                update(() => {
                                  const other = s.team.find((o) => o.key === value);
                                  if (!other) return;
                                  const fields = [
                                    "name",
                                    "model",
                                    "wins",
                                    "lessons",
                                    "skills",
                                  ] as const;
                                  const a = Object.fromEntries(fields.map((f) => [f, m[f]])),
                                    b = Object.fromEntries(fields.map((f) => [f, other[f]]));
                                  Object.assign(m, b);
                                  Object.assign(other, a);
                                })
                              }
                            />
                          )}
                          {m.key !== "lead" && (
                            <>
                              <SettingsSelect
                                label="执行主机"
                                value={
                                  choices?.key === m.key
                                    ? choices.server
                                    : m.auto
                                      ? "auto"
                                      : m.server || "local"
                                }
                                options={[
                                  { value: "local", label: "当前工作区" },
                                  { value: "auto", label: "自动选机" },
                                  ...hosts.map((h) => ({
                                    value: h.serverId,
                                    label: h.label + " · " + h.status,
                                  })),
                                ]}
                                onValueChange={(value) => {
                                  const token = ++request.current;
                                  list(null);
                                  if (value === "local" || value === "auto") {
                                    update(() =>
                                      Object.assign(m, {
                                        auto: value === "auto",
                                        server: "",
                                        workspace: workspaceId,
                                        label: "当前工作区",
                                      }),
                                    );
                                    return;
                                  }
                                  list({ key: m.key, server: value, items: [] });
                                  void Promise.resolve()
                                    .then(() => net.api(value).workspaces.list())
                                    .then(({ entries }) => {
                                      if (token !== request.current) return;
                                      if (!entries.length) throw Error("该主机没有可用工作区");
                                      list({
                                        key: m.key,
                                        server: value,
                                        items: entries.map((w) => ({
                                          id: w.id,
                                          label: w.workspaceDirectory || w.name || w.id,
                                        })),
                                      });
                                    })
                                    .catch((e) => {
                                      if (token === request.current) {
                                        list(null);
                                        warn(String(e));
                                      }
                                    });
                                }}
                              />
                              {choices?.key === m.key ? (
                                <SettingsSelect
                                  label="选择工作区"
                                  value=""
                                  disabled={!choices.items.length}
                                  options={[
                                    {
                                      value: "",
                                      label: choices.items.length ? "请选择" : "加载中…",
                                    },
                                    ...choices.items.map((w) => ({ value: w.id, label: w.label })),
                                  ]}
                                  onValueChange={(id) => {
                                    const w = choices.items.find((x) => x.id === id);
                                    if (w)
                                      update(() => {
                                        Object.assign(m, {
                                          server: choices.server,
                                          workspace: w.id,
                                          label: w.label,
                                          auto: false,
                                        });
                                        list(null);
                                      });
                                  }}
                                />
                              ) : (
                                <Text numberOfLines={2} style={muted}>
                                  {m.auto ? "按项目、模型和负载分配" : m.label}
                                </Text>
                              )}
                            </>
                          )}
                        </>
                      )}
                    </>
                  )}
                  {s.sessions
                    .filter(
                      (t) =>
                        t.key === m.key ||
                        (m.key === "scout" && t.key.startsWith("reserve-")) ||
                        (m.key === "reviewer" && t.key.startsWith("review-")),
                    )
                    .map((t) => (
                      <View key={t.key} style={row}>
                        <Text selectable style={muted}>
                          {t.server || host.label} · {t.cwd || t.workspace} {t.branch}{" "}
                          {t.creating ? "连接中" : ""}
                        </Text>
                        {m.key !== "lead" && open(t)}
                      </View>
                    ))}
                </View>
              ))}
            {!!s.log.length && (
              <View style={card}>
                <Text style={fg}>战况与验收</Text>
                <Text selectable style={muted}>
                  {[...s.checks, ...s.log].join("\n")}
                </Text>
              </View>
            )}
            {s.history.map((h, i) => (
              <View style={card} key={i}>
                <Text style={fg}>
                  {h.won ? "已验收" : "历史战役"} · {h.task}
                </Text>
                <Text selectable style={muted}>
                  {h.result}
                </Text>
                <View style={row}>{h.sessions.map((t) => open(t))}</View>
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}
