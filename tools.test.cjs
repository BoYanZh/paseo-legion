const { test } = require("node:test");
const assert = require("node:assert/strict");
require("./test-loader.cjs")();
const { registerTools } = require("./server/tools.ts");

function harness() {
  let open;
  const calls = [];
  const server = { addHook: (_name, handler) => ((open = handler), () => {}) };
  const api = {
    async start(state, requester, paseo) {
      calls.push({ kind: "start", state, requester, paseo });
      return state.id;
    },
    async status(id, requester) {
      calls.push({ kind: "status", id, requester });
      return require("./shared/campaign.ts").fresh("ws");
    },
    async stop(id, requester) {
      calls.push({ kind: "stop", id, requester });
    },
  };
  registerTools(server, api);
  const request = (patch = {}) => ({
    request: {
      agentId: "agent-1",
      workspaceId: "ws",
      provider: "codex",
      cwd: "/repo",
      reason: "create",
      purpose: "interactive",
      title: null,
      background: false,
      labels: {},
      metadata: {},
      capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
      tools: [],
      env: {},
      mcpServers: [],
      ...patch,
    },
  });
  return { calls, getHook: () => open, request };
}

test("tools attach only to interactive, non-Legion member sessions", async () => {
  const h = harness();
  const opened = await h.getHook()(h.request());
  assert.deepEqual(
    opened.tools.map((tool) => tool.name),
    ["legion_start", "legion_status", "legion_stop"],
  );
  for (const patch of [
    { background: true },
    { purpose: "history" },
    { workspaceId: null },
    {
      capabilities: { tools: false, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    },
    { metadata: { "legion.member": true } },
    { metadata: { "legion.launch": { id: "launch" } } },
    { labels: { "legion/member": "true" } },
  ])
    assert.equal(await h.getHook()(h.request(patch)), undefined);
});

test("start validates explicit remote assignments and begins code at scout under Auto-review", async () => {
  const h = harness();
  const tool = (await h.getHook()(h.request())).tools.find((item) => item.name === "legion_start");
  let disposed = false;
  const paseo = {
    workspaces: { ref: () => ({ refresh: async () => ({ id: "ws" }) }) },
    hosts: {
      list: async () => ({
        self: { serverId: "local", label: "desktop" },
        hosts: [{ serverId: "remote", label: "debian", enabled: true, status: "online" }],
      }),
      client: async () => ({
        workspaces: {
          ref: (id) => ({ refresh: async () => (id === "remote-ws" ? { id } : null) }),
        },
        dispose: async () => {
          disposed = true;
        },
      }),
    },
  };
  const result = await tool.execute(
    tool.input.parse({
      task: "Fix the tests",
      mode: "code",
      formation: "pincer",
      assignments: [
        { member: "a", server: "remote", workspace: "remote-ws", model: "codex/gpt-6.3-astra" },
      ],
    }),
    { agent: { id: "agent-1", workspaceId: "ws" }, paseo },
  );
  assert.equal(result.isError, undefined);
  assert.equal(h.calls[0].requester, "agent-1");
  assert.equal(h.calls[0].paseo, paseo);
  assert.equal(h.calls[0].state.phase, "scout");
  assert.equal(h.calls[0].state.codexMode, "auto-review");
  assert.equal(h.calls[0].state.team.find((member) => member.key === "a").workspace, "remote-ws");
  assert.equal(disposed, true);
});

test("status and stop pass the requesting agent for ownership checks", async () => {
  const h = harness();
  const tools = (await h.getHook()(h.request())).tools;
  const status = tools.find((tool) => tool.name === "legion_status");
  const stop = tools.find((tool) => tool.name === "legion_stop");
  await status.execute({ id: "campaign-1" }, { agent: { id: "agent-2" } });
  await stop.execute({ id: "campaign-1" }, { agent: { id: "agent-2" } });
  assert.deepEqual(
    h.calls.map(({ kind, id, requester }) => [kind, id, requester]),
    [
      ["status", "campaign-1", "agent-2"],
      ["stop", "campaign-1", "agent-2"],
    ],
  );
});
