const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const source = fs.readFileSync("shared/ranks.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const loaded = { exports: {} };
new Function("module", "exports", compiled.outputText)(loaded, loaded.exports);
const { abilityPrompt, abilities, rank, slotsForWins } = loaded.exports;

assert.deepEqual([0, 1, 3, 6, 10, 15, 22, 30].map(rank), [
  "新兵",
  "下士",
  "中士",
  "少尉",
  "中尉",
  "上尉",
  "少校",
  "上校",
]);
assert.equal(rank(2), "下士");
assert.equal(rank(29), "少校");
assert.equal(rank(-1), "新兵");
assert.equal(rank(Number.NaN), "新兵");
assert.equal(rank(Number.POSITIVE_INFINITY), "新兵");
assert.equal(rank(1_000_000), "上校");

assert.deepEqual(
  [0, 1, 2, 3, 6, 30, Number.MAX_SAFE_INTEGER].map(slotsForWins),
  [0, 1, 1, 2, 3, 7, 7]
);
assert.equal(abilityPrompt(0, ["先测后交"]), "");
assert.equal(
  abilityPrompt(1, ["先测后交", "小步改动"]),
  "已解锁的工作习惯。它们只影响做事方式，仍须遵守任务权限、用户确认和安全限制。\n- 交付前运行与改动相关的测试，并报告实际命令和结果。"
);
assert.equal(abilityPrompt(30, ["unknown"]), "");
assert.equal(
  abilityPrompt(3, ["先测后交", "先测后交", "小步改动", "先读接口"]),
  "已解锁的工作习惯。它们只影响做事方式，仍须遵守任务权限、用户确认和安全限制。\n- 交付前运行与改动相关的测试，并报告实际命令和结果。\n- 每次改动围绕一个目的，避免无关的顺手修改。"
);
assert.equal(
  abilityPrompt(30, [
    "先测后交",
    "小步改动",
    "先读接口",
    "受阻给选项",
    "分步验证",
    "简短交接",
    "同步迁移",
    "未知",
  ]).split("\n").length,
  8
);
for (const instruction of Object.values(abilities)) {
  assert.doesNotMatch(instruction, /绕过|跳过|无需确认|扩大权限|忽略限制/);
}
assert.deepEqual(Object.keys(abilities), [
  "先测后交",
  "小步改动",
  "先读接口",
  "受阻给选项",
  "分步验证",
  "简短交接",
  "同步迁移",
]);

console.log(
  "PASS win-based ranks, earned ability slots, bounded selections and permission-preserving prompt"
);
