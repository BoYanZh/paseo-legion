const React = require("react"),
  { act, create } = require("react-test-renderer"),
  ts = require("typescript"),
  assert = require("node:assert/strict");
global.IS_REACT_ACT_ENVIRONMENT = true;
const sent = [];
let state = {
    task: "",
    race: false,
    slots: ["", "", ""].map(() => ({
      server: "",
      workspace: "local",
      label: "当前工作区",
      model: "codex/gpt-6.3-astra",
      id: "",
    })),
  },
  registered,
  fail = true,
  calls = [];
function api(host) {
  return {
    workspaces: {
      list: async () => ({
        entries: [{ id: "mac123", workspaceDirectory: "/repo" }],
      }),
      ref: (workspace) => ({
        agents: {
          create: async (opts) => {
            calls.push({ host, workspace, ...opts });
            if (host === "Mac" && fail) throw Error("offline");
            return { id: host + calls.length };
          },
        },
      }),
    },
    agents: {
      ref: (id) => ({
        send: async (message, opts) => sent.push({ id, message, opts }),
        refresh: async () => ({ agent: { status: "idle" } }),
        timeline: {
          refetch: async () => ({
            entries: [{ item: { type: "assistant_message", text: "report-" + id } }],
          }),
        },
      }),
    },
  };
}
let launcher, selector;
const setup = {
  host: { id: "pc" },
  project: { id: "project", name: "Demo" },
  isolation: "local",
  branch: null,
  baseRef: null,
  metadata: {},
};
const created = [],
  opened = [];
const local = api("PC"),
  sdk = {
    useComposer: () => ({ context: "new-workspace", agent: { metadata: {} } }),
    useNewWorkspace: () => setup,
    usePaseo: () => local,
    useHosts: () => [{ serverId: "Mac", label: "Mac", status: "online" }],
    getPaseoClient: api,
    useTabState: (_, s, d) => [s.safeParse(state).data ?? d, (v) => (state = v)],
  };
require("./test-loader.cjs")(sdk);
const mod = require("./index.client.tsx");
const cleanup = mod.default({
  workspaceLayout: () => ({
    get: () => ({ tabs: [{ id: "legion-tab" }] }),
    subscribe: () => () => {},
  }),
  addComposerItem: (p) => (selector = p),
  addNewWorkspaceItem: (p) => (launcher = p),
  paseo: {
    projects: {
      list: async () => ({ projects: [{ projectId: "project", projectRootPath: "/demo" }] }),
    },
    workspaces: {
      create: async (opts) => {
        created.push(opts);
        return { id: "opened" };
      },
    },
  },
  openPanel: (id, options) => opened.push([id, options]),
  addWorkspacePanel: (p) => (registered = p),
});
assert.equal(typeof cleanup, "function");
async function main() {
  let ui;
  await act(async () => {
    ui = create(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(launcher.Component),
        React.createElement(selector.Component),
      ),
    );
  });
  assert.equal(ui.root.findAllByType("Action").length, 0);
  const menu = ui.root.findByType("Select").props;
  assert.equal(menu.options.at(-1).label, "高级设置");
  const launch = { onPress: () => menu.onValueChange({ value: "settings" }) };
  await act(async () => Promise.all([launch.onPress(), launch.onPress()]));
  assert.equal(created.length, 1);
  assert.equal(created[0].source.path, "/demo");
  assert.ok(!created[0].agent);
  assert.deepEqual(opened, [["legion", { workspaceId: "opened", location: "workspace" }]]);
  setup.isolation = "worktree";
  setup.baseRef = { type: "branch", name: "refs/heads/main" };
  setup.branch = "trial";
  await act(async () => launch.onPress());
  assert.equal(created[1].source.branchName, "trial");
  assert.equal(created[1].source.baseBranch, "refs/heads/main");
  await act(async () => ui.unmount());
  const mount = (compact) =>
    act(async () => {
      ui = create(
        React.createElement(registered.Component, {
          host: { label: "PC" },
          theme: { colors: { foreground: "#fff", surface0: "#111" } },
          layout: { compact },
          workspaceId: "local",
          tab: { id: "legion-tab" },
        }),
      );
    });
  const click = async (label) => {
    const b = ui.root
      .findAllByType("Pressable")
      .find((x) => x.findAllByType("Text").some((t) => t.props.children === label));
    assert.ok(b, label);
    assert.ok(!b.props.disabled, label);
    await act(async () => {
      b.props.onPress();
    });
  };
  await mount(false);
  assert.equal(calls.length, 0);
  await act(async () => ui.root.findAllByType("TextInput")[0].props.onChangeText("test"));
  await click("Mac · online");
  await click("/repo · mac123");
  await click("出征 · 启动 2 个 Agent");
  assert.equal(state.slots[1].id, "PC3");
  assert.equal(state.slots[0].id, "");
  fail = false;
  await click("补派缺席成员");
  assert.equal(calls.length, 4);
  assert.equal(calls[3].workspace, "mac123");
  await act(async () => ui.unmount());
  await mount(true);
  assert.equal(calls[0].prompt, undefined);
  assert.match(calls[0].title, /指挥官/);
  assert.equal(sent.length, 0);
  await click("发送两份报告给指挥官");
  assert.equal(sent[0].id, "PC1");
  assert.equal(sent[0].opts.activeTurnBehavior, "queue");
  assert.match(sent[0].message, /report-Mac4/);
  assert.match(sent[0].message, /report-PC3/);
  assert.equal(calls.length, 4);
  await act(async () => ui.unmount());
  await mount(false);
  assert.equal(state.slots[2].summary, "sent");
  assert.equal(sent.length, 1);
  assert.ok(
    !ui.root
      .findAllByType("Pressable")
      .some((b) => b.findByType("Text").props.children === "发送两份报告给指挥官"),
  );
  await act(async () => ui.unmount());
  delete state.slots[2].summary;
  await mount(true);
  assert.equal(state.slots[2].id, "PC1");
  assert.equal(sent.length, 1);
  await act(async () => ui.unmount());
  state.slots[2].id = "";
  await mount(false);
  await click("发送两份报告给指挥官");
  assert.equal(sent[1].id, "PC5");
  assert.equal(calls[4].prompt, undefined);
  await click("新战役");
  await click("确认清空面板，保留会话运行");
  assert.equal(state.slots[0].server, "Mac");
  assert.equal(state.task, "");
  await act(async () => ui.unmount());
  state = undefined;
  await mount(true);
  await act(async () => ui.root.findAllByType("TextInput")[0].props.onChangeText("新版"));
  async function choose(label, value) {
    const select = ui.root.findAllByType("SettingsSelect").find((x) => x.props.label === label);
    assert.ok(select.props.options.some((x) => x.value === value));
    await act(async () => select.props.onValueChange(value));
  }
  await choose("任务模式", "code");
  await choose("队形", "pincer");
  await choose("Codex 权限", "auto-review");
  await click("小队");
  await act(async () => ui.root.findByProps({ accessibilityLabel: "成员 scout" }).props.onPress());
  await choose("执行主机", "Mac");
  await choose("选择工作区", "mac123");
  assert.equal(state.team.find((m) => m.key === "scout").workspace, "mac123");
  assert.equal(state.team.find((m) => m.key === "scout").server, "Mac");
  assert.equal(state.codexMode, "auto-review");
  await act(async () => ui.unmount());
  await mount(true);
  assert.equal(
    ui.root.findAllByType("SettingsSelect").find((x) => x.props.label === "Codex 权限").props.value,
    "auto-review",
  );
  const countBefore = calls.length;
  await click("出征 · 调查并制定简报");
  assert.equal(state.phase, "scout");
  assert.equal(state.formation, "pincer");
  assert.equal(state.sessions.length, 2);
  assert.equal(state.sessions[0].key, "lead");
  assert.equal(state.jobs.length, 1);
  assert.deepEqual(
    calls.slice(countBefore).map((x) => x.config.modeId),
    ["auto-review", "auto-review"],
  );
  assert.equal(ui.root.findByType("AgentChat").props.agentId, state.sessions[0].agent);
  await click("战况");
  await click("暂停");
  await act(async () => ui.unmount());
  await mount(false);
  assert.equal(state.hold, "paused");
  assert.equal(state.task, "新版");
  const root = ui.root.findAllByType("View").find((x) => x.props.onLayout);
  await act(async () => root.props.onLayout({ nativeEvent: { layout: { width: 1200 } } }));
  assert.ok(ui.root.findByType("AgentChat"));
  await act(async () => ui.root.findByProps({ accessibilityLabel: "成员 lead" }).props.onPress());
  const beforeStop = sent.length;
  await click("成员指令");
  assert.ok(
    ui.root.findAllByType("TextInput").some((t) => t.props.accessibilityLabel === "任务或追加要求"),
  );
  await click("全队停止");
  assert.equal(state.hold, "stopped");
  await click("收兵");
  await click("确认 · 收兵");
  assert.equal(state.phase, "closed");
  await act(async () => ui.unmount());
  await mount(true);
  assert.equal(state.phase, "closed");
  assert.equal(sent.length, beforeStop);
  await click("保留记录并新建战役");
  assert.equal(state.phase, "draft");
  assert.equal(state.codexMode, "auto-review");
  assert.equal(state.history[0].task, "新版");
  assert.equal(state.history[0].sessions.length, 2);
  assert.equal(state.formation, "pincer");
  await act(async () => ui.unmount());
  cleanup();
  console.log("PASS panel, remote routing, partial failure, retry, remount, synthesis, reset");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
