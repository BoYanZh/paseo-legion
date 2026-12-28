const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { create, act } = require("react-test-renderer");
const ts = require("typescript");
global.IS_REACT_ACT_ENVIRONMENT = true;

function loadTypeScript(file, jsx, overrides = {}) {
  const source = fs.readFileSync(path.join(__dirname, file), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: jsx ? ts.JsxEmit.ReactJSX : undefined,
    },
  }).outputText;
  const moduleObject = { exports: {} };
  const localRequire = (name) => Object.prototype.hasOwnProperty.call(overrides, name)
    ? overrides[name]
    : require(name);
  new Function("exports", "require", "module", js)(moduleObject.exports, localRequire, moduleObject);
  return moduleObject.exports;
}
const strategy = loadTypeScript("shared/strategy.ts", false);
const reactNative = { View: "View", Text: "Text" };
const { BattleMap } = loadTypeScript("client/battle-map.tsx", true, {
  "react-native": reactNative,
  "../shared/strategy": strategy,
});
const theme = { colors: {
  foreground: "#fff",
  foregroundMuted: "#aaa",
  surface0: "#111",
  surface1: "#222",
} };

function makeState(overrides = {}) {
  return {
    version: 2,
    id: "campaign-1",
    task: "完成 API 和类型检查",
    team: [
      { key: "lead", name: "指挥官", model: "m", server: "", workspace: "w", auto: false, label: "local", wins: 0, lessons: [] },
      { key: "scout", name: "斥候", model: "m", server: "", workspace: "w", auto: false, label: "local", wins: 0, lessons: [] },
      { key: "reviewer", name: "审查官", model: "m", server: "", workspace: "w", auto: false, label: "local", wins: 0, lessons: [] },
      { key: "a", name: "工兵甲", model: "m", server: "", workspace: "w", auto: false, label: "local", wins: 0, lessons: [] },
      { key: "b", name: "工兵乙", model: "m", server: "", workspace: "w", auto: false, label: "local", wins: 0, lessons: [] },
    ],
    mode: "code",
    formation: "relay",
    rules: "",
    budget: "20",
    minutes: "60",
    commands: "npm test",
    shell: "powershell",
    limit: "8",
    phase: "review",
    hold: "",
    notice: "",
    started: 1,
    seq: 1,
    cycles: 0,
    sessions: [
      { key: "a", server: "mac", workspace: "wa", agent: "aa", branch: "legion/a", cwd: "/repo-a", creating: false, cost: 0 },
      { key: "b", server: "", workspace: "wb", agent: "bb", branch: "legion/b", cwd: "C:/repo-b", creating: false, cost: 0 },
    ],
    jobs: [
      { who: "reviewer", target: "review-a", text: "", message: "m1", status: "waiting", result: "", turn: "" },
      { who: "b", target: "b", text: "", message: "m2", status: "waiting", result: "", turn: "" },
    ],
    reports: [],
    log: [],
    plan: JSON.stringify({
      rounds: [{ title: "API 实现", tasks: [{ memberId: "a", what: "实现请求处理", area: "src/api" }] }],
      conflicts: [{ path: "src/api/types.ts", memberIds: ["a", "b"] }],
    }),
    owners: { c1: "a" },
    rounds: [
      { title: "API 实现", tasks: [{ memberId: "a", what: "实现请求处理", area: "src/api" }] },
      { title: "API 审查", tasks: [{ memberId: "reviewer", what: "审查实现请求处理", area: "src/api" }] },
      { title: "类型修正", tasks: [{ memberId: "b", what: "修正返回类型", area: "src/types" }] },
    ],
    index: 0,
    retry: [],
    checks: ["通过 a #0 npm test", "运行 b #0 npm test"],
    checked: ["a"],
    seen: [],
    reviewed: [],
    rejected: [],
    support: [],
    withdrawn: [],
    lastProgress: 0,
    stall: false,
    won: false,
    credited: false,
    history: [],
    ...overrides,
  };
}

function renderText(state) {
  let tree;
  act(() => {
    tree = create(React.createElement(BattleMap, { s: state, theme }));
  });
  const text = tree.root.findAllByType("Text").map((node) =>
    node.children.map((child) => typeof child === "string" ? child : "").join("")
  ).join("\n");
  act(() => tree.unmount());
  return text;
}

const waiting = renderText(makeState());
assert.match(waiting, /src\/api/);
assert.match(waiting, /第 1 轮 · API 实现/);
assert.match(waiting, /工兵甲 · 实现请求处理/);
assert.match(waiting, /等待审查/);
assert.match(waiting, /第 2 轮 · API 审查/);
assert.match(waiting, /等待报告/);
assert.match(waiting, /src\/api\/types\.ts · 归 工兵甲/);
assert.match(waiting, /工兵甲 · 全部通过/);
assert.match(waiting, /工兵乙 · 运行中或结果待核对/);
assert.match(waiting, /第 3 轮 · 类型修正/);
assert.match(waiting, /工兵乙 · 修正返回类型/);
assert.match(waiting, /待开始/);

const approved = renderText(makeState({
  phase: "check",
  index: 3,
  jobs: [],
  reviewed: ["0:a"],
  checks: ["通过 a #0 npm test", "失败 b #0 npm test"],
  checked: ["a"],
}));
assert.match(approved, /审查通过/);
assert.match(approved, /工兵乙 · 有失败结果/);

const rework = renderText(makeState({
  phase: "work",
  index: 3,
  jobs: [{ who: "a", target: "a", text: "", message: "m3", status: "sending", result: "", turn: "" }],
  reviewed: [],
  rejected: ["0:a"],
  checked: [],
  checks: [],
}));
assert.match(rework, /返工 · 派遣中/);
assert.match(rework, /审查打回/);
assert.match(rework, /工兵乙 · 待验收/);

const postAcceptanceReview = renderText(makeState({
  phase: "review",
  index: 3,
  jobs: [{ who: "reviewer", target: "review-a", text: "", message: "m4", status: "waiting", result: "", turn: "" }],
  rejected: ["0:a"],
  checked: [],
  checks: [],
}));
assert.match(postAcceptanceReview, /复审 · 等待报告/);

console.log("PASS directory grouping, active round and job states, conflict ownership, review gates, and workspace acceptance");

