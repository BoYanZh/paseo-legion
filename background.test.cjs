const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
require("./test-loader.cjs")();
const { background } = require("./server/background"),
  { begin, fresh } = require("./shared/campaign");
test("daemon restores snapshot, rejects stale changes and never redispatches a previous campaign", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "legion-bg-"));
  const handlers = {},
    server = {
      addHook() {},
      handle(c, h) {
        handlers[c.name] = h;
      },
    };
  const ctx = { paseo: {}, account: { permissions: ["daemon.manage"] } };
  let close = background(server, root);
  const s = fresh("w");
  s.task = "test";
  begin(s);
  s.hold = "paused";
  const args = { workspace: "w", id: s.id, action: "sync", revision: -1 };
  const call = (opts, caller = ctx) => handlers["legion.sync"]({ ...args, ...opts }, caller);
  try {
    await assert.rejects(call({ state: s }, { account: { permissions: [] } }), /管理权限/);
    const r = await call({ state: s });
    assert.equal(r.revision, 1);
    close();
    close = background(server, root);
    assert.equal((await call({})).state.hold, "paused");
    assert.equal((await call({ state: { ...s, hold: "" } })).conflict, true);
    assert.equal((await call({})).state.hold, "paused");
    assert.equal((await call({ revision: 1, state: { ...s, phase: "closed" } })).conflict, false);
    assert.equal((await call({ state: s })).state.phase, "closed");
    await assert.rejects(call({ workspace: "other" }), /来源/);
  } finally {
    close();
    fs.rmSync(root, { force: true, recursive: true });
  }
});
test("only a confirmed idle member with a missing reply gets one reminder", async () => {
  const { Controller } = require("./shared/runtime");
  const s = fresh("w");
  s.task = "fixture";
  s.mode = "code";
  begin(s);
  const j = s.jobs[0];
  j.status = "waiting";
  for (const key of ["lead", "scout"])
    s.sessions.push({
      key,
      agent: key,
      workspace: "w",
      server: "",
      branch: "",
      cwd: "",
      creating: false,
      cost: null,
    });
  let status = "running",
    sent = [];
  const api = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { status } }),
        timeline: {
          refetch: async () => ({
            entries: [{ item: { type: "user_message", messageId: j.message } }],
          }),
        },
        send: async (text) => sent.push(text),
      }),
    },
  };
  const ctl = new Controller(s, { workspace: "w", online: [], api: () => api }, () => {});
  s.stall = true;
  await ctl.tick();
  assert.equal(sent.length, 0);
  status = "idle";
  await ctl.tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /不要重复/);
  s.stall = true;
  await ctl.tick();
  assert.equal(sent.length, 1);
});
test("panel hands off to the daemon and does not run local agents", async () => {
  const { CampaignScheduler } = require("./client/scheduler");
  const state = fresh("w");
  state.task = "fixture";
  begin(state);
  let creates = 0,
    updates = 0;
  const scheduler = new CampaignScheduler({
    rpc: async (_, input) => {
      if (input.state) creates++;
      return { revision: 1, conflict: false, busy: false, state: input.state };
    },
  });
  const run = scheduler.get(
    "w",
    "tab",
    state,
    {
      workspace: "w",
      online: [],
      api() {
        throw Error("local execution");
      },
    },
    () => updates++,
  );
  await run.ctl.tick();
  await run.ctl.tick();
  assert.equal(creates, 1);
  assert.equal(updates, 1);
  assert.equal(run.ctl.s.hold, "");
  scheduler.dispose();
});
