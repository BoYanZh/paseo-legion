import React from "react";
import { Text, View } from "react-native";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { parseBriefing } from "../shared/strategy";
import type { State } from "../shared/campaign";

type MapState = State & {
  reviewed?: string[];
  rejected?: string[];
};
type RoundTask = State["rounds"][number]["tasks"][number];
type Entry = { roundIndex: number; title: string; task: RoundTask };
type JobState = State["jobs"][number]["status"];

const phaseLabel: Record<State["phase"], string> = {
  draft: "待出征",
  scout: "斥候调查",
  plan: "拟定简报",
  approval: "待简报审批",
  work: "实施中",
  review: "审查中",
  check: "工作区验收",
  summary: "指挥官汇总",
  discussion: "可继续对话",
  follow: "追加任务",
  closed: "已收兵",
};

function jobLabel(status: JobState): string {
  return {
    new: "待派遣",
    sending: "派遣中",
    waiting: "等待报告",
    done: "报告已到",
  }[status];
}

function memberName(s: State, key: string): string {
  return s.team.find((m) => m.key === key)?.name || key;
}

function keyFor(roundIndex: number, memberId: string): string {
  return roundIndex + ":" + memberId;
}

function acceptanceLabel(s: MapState, key: string): string {
  if (!s.commands.trim()) return "未设置验收命令";
  if (s.checked.includes(key)) return "全部通过";
  const prefix = key + " #";
  if (s.checks.some((line) => line.startsWith("运行 " + prefix))) {
    return "运行中或结果待核对";
  }
  if (s.checks.some((line) => line.startsWith("失败 " + prefix))) {
    return "有失败结果";
  }
  return "待验收";
}

function workJob(s: State, task: RoundTask) {
  return s.jobs.find((j) => j.who === task.memberId && j.target === task.memberId);
}

function sourceWorkers(s: State, roundIndex: number, review: RoundTask): string[] {
  const source = s.rounds[roundIndex - 1];
  if (!source) return [];
  const workers = source.tasks.filter((t) => t.memberId !== "reviewer");
  const matching = workers.filter((t) => {
    if (review.area && t.area === review.area) return true;
    const description = t.what.trim();
    return !!description && review.what.includes(description);
  });
  return [...new Set((matching.length ? matching : workers).map((t) => t.memberId))];
}

function reviewJob(s: State, roundIndex: number, task: RoundTask) {
  const workers = sourceWorkers(s, roundIndex, task);
  const currentGate = s.index === roundIndex - 1;
  const postAcceptanceGate = s.index >= s.rounds.length && workers.some((key) =>
    (s as MapState).rejected?.includes(keyFor(roundIndex - 1, key)),
  );
  if (s.phase !== "review" || (!currentGate && !postAcceptanceGate)) return undefined;
  return s.jobs.find(
    (j) =>
      j.who === "reviewer" &&
      (workers.length === 0 || workers.some((key) => j.target === "review-" + key)),
  );
}

function taskStatus(s: MapState, entry: Entry): string {
  const { roundIndex, task } = entry;
  if (task.memberId === "reviewer") {
    const workers = sourceWorkers(s, roundIndex, task);
    const sourceIndex = Math.max(0, roundIndex - 1);
    if (!workers.length) return "未关联审查对象";
    const rejected = workers.some((key) => s.rejected?.includes(keyFor(sourceIndex, key)));
    const approved = workers.length > 0 && workers.every((key) => s.reviewed?.includes(keyFor(sourceIndex, key)));
    const active = reviewJob(s, roundIndex, task);
    if (active) return (rejected ? "复审 · " : "审查 · ") + jobLabel(active.status);
    if (rejected) return "审查打回，等待返工或复审";
    if (approved) return "审查通过";
    return roundIndex === s.index + 1 && s.phase === "review" ? "等待审查报告" : "未记录审查结论";
  }

  const marker = keyFor(roundIndex, task.memberId);
  if (s.rejected?.includes(marker)) {
    const repair = s.phase === "work" ? workJob(s, task) : undefined;
    return repair ? "返工 · " + jobLabel(repair.status) : "审查打回，待返工";
  }
  if (s.reviewed?.includes(marker)) return "审查通过";
  const active = s.phase === "work" && (roundIndex === s.index || (s.index >= s.rounds.length && s.rejected?.includes(marker)))
    ? workJob(s, task)
    : undefined;
  if (active) return jobLabel(active.status);
  if (s.phase === "review" && roundIndex === s.index) return "工作完成，等待审查";
  if (s.phase === "check" && roundIndex < s.rounds.length) return "审查状态未知或未通过";
  if (roundIndex < s.index) return "未记录审查结论";
  return "待开始";
}

function conflictRows(s: MapState) {
  if (!s.plan.trim()) return [];
  try {
    return parseBriefing(s.plan, ["a", "b"]).conflicts;
  } catch {
    return [];
  }
}

export function BattleMap({
  s,
  theme,
}: {
  s: State;
  theme: PluginWorkspacePanelProps["theme"];
}) {
  const state = s as MapState;
  const c = theme.colors;
  const foreground = { color: c.foreground };
  const muted = { color: c.foregroundMuted };
  const card = {
    backgroundColor: c.surface1,
    borderRadius: 10,
    padding: 12,
    gap: 8,
  };
  const row = {
    flexDirection: "row" as const,
    flexWrap: "wrap" as const,
    alignItems: "center" as const,
    gap: 6,
  };
  const directories = new Map<string, Entry[]>();
  state.rounds.forEach((round, roundIndex) => {
    round.tasks.forEach((task) => {
      const directory = task.area?.trim().replace(/\\/g, "/") || "未指定目录";
      const items = directories.get(directory) ?? [];
      items.push({ roundIndex, title: round.title, task });
      directories.set(directory, items);
    });
  });
  const conflicts = conflictRows(state);
  const participants = ["a", "b"].filter((key) =>
    state.sessions.some((session) => session.key === key),
  );

  return (
    <View style={{ gap: 10 }}>
      <View style={card}>
        <View style={row}>
          <Text style={{ ...foreground, fontWeight: "700" }}>战场地图</Text>
          <Text style={muted}>{phaseLabel[state.phase]}</Text>
          {!!state.hold && <Text style={foreground}>已暂停或停止调度</Text>}
        </View>
        {!state.rounds.length ? (
          <Text style={muted}>尚无已批准的目录任务。</Text>
        ) : (
          [...directories.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([directory, entries]) => (
              <View key={directory} style={card}>
                <Text selectable style={{ ...foreground, fontWeight: "700" }}>
                  {directory}
                </Text>
                {entries.map((entry) => {
                  const { roundIndex, title, task } = entry;
                  return (
                    <View
                      key={roundIndex + ":" + task.memberId + ":" + task.what}
                      style={{ gap: 3, paddingVertical: 3 }}
                    >
                      <Text style={muted}>
                        第 {roundIndex + 1} 轮 · {title}
                      </Text>
                      <Text selectable style={foreground}>
                        {memberName(state, task.memberId)} · {task.what}
                      </Text>
                      <Text style={muted}>状态 · {taskStatus(state, entry)}</Text>
                    </View>
                  );
                })}
              </View>
            ))
        )}
        {!!conflicts.length && (
          <View style={{ gap: 4 }}>
            <Text style={{ ...foreground, fontWeight: "600" }}>文件冲突归属</Text>
            {conflicts.map((conflict) => {
              const owner = state.owners[conflict.id];
              return (
                <Text key={conflict.id} selectable style={muted}>
                  {conflict.path} · {owner ? "归 " + memberName(state, owner) : "尚未分配"}
                </Text>
              );
            })}
          </View>
        )}
      </View>
      <View style={card}>
        <Text style={{ ...foreground, fontWeight: "700" }}>全工作区验收</Text>
        {!state.commands.trim() ? (
          <Text style={muted}>未设置验收命令，不计验收通过。</Text>
        ) : (
          <>
            <Text selectable style={muted}>
              {state.commands.split(/\r?\n/).map((command) => command.trim()).filter(Boolean).join(" · ")}
            </Text>
            {participants.length ? (
              <View style={row}>
                {participants.map((key) => (
                  <Text key={key} style={muted}>
                    {memberName(state, key)} · {acceptanceLabel(state, key)}
                  </Text>
                ))}
              </View>
            ) : (
              <Text style={muted}>还没有可验收的工兵工作区。</Text>
            )}
          </>
        )}
      </View>
    </View>
  );
}

