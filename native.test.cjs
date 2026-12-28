const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  React = require("react"),
  { act, create } = require("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;
const composer = {
  context: "new-workspace",
  agent: { metadata: {} },
  async setMetadata(p) {
    Object.assign(this.agent.metadata, p);
  },
};
require("./test-loader.cjs")({ useComposer: () => composer });
const { NativeLaunch, NativeSelector } = require("./client/native.tsx"),
  server = require("./index.server.ts").default;
const hooks = {},
  opened = [];
let handler;
const close = server({ handle: (c, h) => {if(c.name==="legion.launch")handler = h}, addHook: (n, h) => (hooks[n] = h) });
const client = {
  subscribe(_, input, push) {
    return Object.assign(handler(input, { push }), { ready: Promise.resolve() });
  },
  paseo: {
    agents: {
      ref: (id) => ({
        refresh: async () => ({
          agent: {
            id,
            workspaceId: "ws",
            provider: "codex",
            model: "gpt-model",
            currentModeId: "auto-review",
            cwd: "/repo",
          },
        }),
        timeline: {
          refetch: async () => ({
            entries: [{ item: { type: "user_message", text: "test the original input" } }],
          }),
        },
      }),
    },
  },
  openPanel: (panel, opts) => opened.push([panel, opts.workspaceId]),
};
test("native submit uses original agent once, preserving model, permissions and task", async () => {
  const launch = new NativeLaunch(client);
  let ui;
  await act(async () => {
    ui = create(React.createElement(NativeSelector, { launch }));
  });
  const pick = ui.root.findByType("Select").props;
  assert.equal(pick.value, "chat");
  const normal = {
    config: { provider: "codex", systemPrompt: "existing" },
    metadata: {},
    workspaceId: "ws",
  };
  assert.equal(await hooks["agent.create.before"]({ request: normal }), normal);
  await act(async () => pick.onValueChange({ value: "pincer" }));
  const request = { ...normal, metadata: composer.agent.metadata };
  const saved = await hooks["agent.create.before"]({ request });
  assert.match(saved.config.systemPrompt, /existing.*指挥官/s);
  const agent = { id: "first", metadata: request.metadata, workspaceId: "ws" };
  await hooks["agent.turn.before"]({ agent });
  await hooks["agent.turn.before"]({ agent });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(opened, [["legion", "ws"]]);
  const s = launch.initial("ws");
  assert.equal(s.phase, "scout");
  assert.equal(s.mode, "code");
  assert.equal(s.formation, "pincer");
  assert.equal(s.task, "test the original input");
  assert.equal(s.sessions[0].agent, "first");
  assert.equal(s.codexMode, "auto-review");
  assert.ok(s.team.every((m) => m.model === "codex/gpt-model"));
  launch.mounted("ws");
  assert.equal(launch.initial("ws"), undefined);
  await act(async () => ui.unmount());
  launch.dispose();
  close();
});
