const rankSteps = [
  { wins: 0, name: "新兵" },
  { wins: 1, name: "下士" },
  { wins: 3, name: "中士" },
  { wins: 6, name: "少尉" },
  { wins: 10, name: "中尉" },
  { wins: 15, name: "上尉" },
  { wins: 22, name: "少校" },
  { wins: 30, name: "上校" },
] as const;

export const abilities: Record<string, string> = {
  先测后交: "交付前运行与改动相关的测试，并报告实际命令和结果。",
  小步改动: "每次改动围绕一个目的，避免无关的顺手修改。",
  先读接口: "改动前先读调用方、被调用方的接口及相关测试。",
  受阻给选项: "遇到阻塞时集中说明问题，给出两个可执行选项及其影响。",
  分步验证: "把任务拆成可验证的步骤，每步完成后检查结果。",
  简短交接: "结束时简要说明改动、依据和验证结果。",
  同步迁移: "修改数据结构时同步更新持久化和兼容迁移，并验证迁移结果。",
};

export function rank(wins: number): string {
  return rankSteps[levelForWins(wins)].name;
}

/** One selectable habit unlocks at each promotion, up to the seven defined habits. */
export function slotsForWins(wins: number): number {
  return levelForWins(wins);
}

/** Returns earned, known habits as a concise prompt fragment. */
export function abilityPrompt(wins: number, selected: string[]): string {
  const limit = slotsForWins(wins);
  if (!limit || !Array.isArray(selected)) return "";
  const earned = [...new Set(selected.filter(isAbility))].slice(0, limit);
  if (!earned.length) return "";
  return [
    "已解锁的工作习惯。它们只影响做事方式，仍须遵守任务权限、用户确认和安全限制。",
    ...earned.map((label) => "- " + abilities[label]),
  ].join("\n");
}

function levelForWins(wins: number): number {
  const count = Number.isFinite(wins) && wins > 0 ? Math.floor(wins) : 0;
  let level = 0;
  for (let i = 1; i < rankSteps.length; i++) {
    if (count < rankSteps[i].wins) break;
    level = i;
  }
  return level;
}

function isAbility(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(abilities, value)
  );
}
