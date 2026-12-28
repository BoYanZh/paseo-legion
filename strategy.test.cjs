const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const file = path.join(__dirname, "shared", "strategy.ts");
const js = ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
}).outputText;
const moduleObject = { exports: {} };
new Function("exports", "require", "module", js)(moduleObject.exports, require, moduleObject);
const strategy = moduleObject.exports;

const briefingInput = {
  rounds: [
    {
      title: "实现",
      tasks: [{ memberId: "a", what: "改解析", area: "src/config" }],
    },
  ],
  conflicts: [{ path: "src/config/types.ts", memberIds: ["a", "b", "a"] }],
  estimate: { minutes: 30, cost: 1.2 },
};
const briefing = strategy.parseBriefing(JSON.stringify(briefingInput), [
  "scout",
  "reviewer",
  "lead",
  "a",
  "b",
]);
assert.equal(briefing.rounds[0].tasks[0].id, "r1-t1");
assert.equal(briefing.rounds[0].tasks[0].memberId, "a");
assert.deepEqual(briefing.conflicts[0].memberIds, ["a", "b"]);
assert.equal(briefing.estimate.cost, 1.2);
const tick = String.fromCharCode(96).repeat(3);
const fenced = strategy.parseBriefing(
  "briefing follows\n" + tick + "json\n" + JSON.stringify(briefingInput) + "\n" + tick,
  ["a", "b"],
);
assert.equal(fenced.rounds.length, 1);
assert.throws(() =>
  strategy.parseBriefing({ rounds: [{ tasks: [{ memberId: "gone", what: "x" }] }] }, ["a"]),
);
assert.throws(() => strategy.parseBriefing({ rounds: [] }, ["a"]));
assert.throws(() =>
  strategy.parseBriefing(
    {
      rounds: Array.from({ length: 9 }, () => ({
        tasks: [{ memberId: "a", what: "x" }],
      })),
    },
    ["a"],
  ),
);

const tasks = [
  { id: "one", memberId: "", what: "第一步", area: "src/a" },
  { id: "two", memberId: "", what: "第二步", area: "src/b" },
];
const relay = strategy.scheduleFormation("relay", tasks, ["a", "b"], "reviewer");
assert.deepEqual(
  relay.map((r) => r.title),
  ["实施 1", "审查 1", "实施 2", "审查 2"],
);
assert.equal(relay[0].tasks[0].memberId, "a");
assert.equal(relay[2].tasks[0].memberId, "b");
const cover = strategy.scheduleFormation("cover", tasks, ["a", "b"], "reviewer");
assert.equal(cover.length, 4);
assert.equal(cover[1].tasks[0].kind, "review");
assert.equal(cover[2].tasks[0].memberId, "a");
assert.notEqual(cover[2].tasks[0].memberId, relay[2].tasks[0].memberId);
const pincer = strategy.scheduleFormation("pincer", tasks, ["a", "b"], "reviewer");
assert.equal(pincer.length, 2);
assert.equal(pincer[0].tasks.length, 2);
assert.equal(
  pincer[1].tasks.every((t) => t.memberId === "reviewer"),
  true,
);
const race = strategy.scheduleFormation("race", tasks, ["a", "b"], "reviewer");
assert.deepEqual(
  race[0].tasks.map((t) => t.memberId),
  ["a", "b"],
);
assert.notEqual(race[0].tasks[0].id, race[0].tasks[1].id);
assert.equal(race.length, 4);
assert.equal(race[2].tasks[0].sourceTaskId, "two");
assert.equal(race[3].tasks[0].kind, "review");
assert.throws(() => strategy.scheduleFormation("pincer", tasks, [], "reviewer"));

const rework = strategy.scheduleRework(tasks[0], "a", "reviewer", "需要检查空路径", 2);
assert.equal(rework.work.tasks[0].sourceTaskId, "one");
assert.equal(rework.review.tasks[0].sourceTaskId, rework.work.tasks[0].id);
assert.notEqual(rework.work.id, rework.review.id);

assert.equal(strategy.parseCommanderRequest("请继续看看"), null);
assert.deepEqual(
  strategy.parseCommanderRequest(
    'LEGION: {"kind":"investigate","target":"a","instructions":"核对失败用例"}',
  ),
  {
    kind: "investigate",
    target: "a",
    instructions: "核对失败用例",
  },
);
assert.equal(strategy.parseCommanderRequest('LEGION: {"kind":"wrong","instructions":"x"}'), null);
assert.deepEqual(strategy.parseReviewVerdict('{"verdict":"approve","findings":"go test passed"}'), {
  verdict: "approve",
  findings: "go test passed",
});
assert.deepEqual(
  strategy.parseReviewVerdict(tick + 'json\n{"verdict":"rework","findings":"缺空值测试"}\n' + tick),
  {
    verdict: "rework",
    findings: "缺空值测试",
  },
);
assert.equal(strategy.parseReviewVerdict('{"verdict":"rework","findings":""}'), null);
assert.equal(strategy.parseReviewVerdict('{"verdict":"approve","findings":""}'), null);
assert.equal(strategy.parseReviewVerdict("approved"), null);
assert.match(
  strategy.commanderPrompt("review", "task", { reports: ["evidence"] }),
  /证据不足必须 rework/,
);
assert.match(strategy.commanderPrompt("investigate", "task"), /LEGION:/);

console.log(
  "PASS strategy parsing, formations, rework gates, commander commands, and review verdicts",
);
assert.equal(
  strategy.parseReviewVerdict('\n\n---\n\n{"verdict":"approve","findings":"OK"}\n').verdict,
  "approve",
);
assert.equal(
  strategy.parseReviewVerdict('rejected\n---\n{"verdict":"approve","findings":"OK"}'),
  null,
);
assert.equal(
  strategy.parseCommanderRequest(
    '\n---\nLEGION: {"kind":"rework","target":"b","instructions":"retry"}',
  ).kind,
  "rework",
);
