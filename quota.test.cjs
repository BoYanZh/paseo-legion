const { test } = require("node:test"),
  assert = require("node:assert/strict");
require("./test-loader.cjs")();
const { guard, evaluate } = require("./server/quota");
const base = () => ({ quota: {}, reserve5: "20", reserveWeek: "10", strictQuota: false, hold: "" });
const usage = (a, b) => ({
  fetchedAt: new Date().toISOString(),
  providers: [
    {
      providerId: "codex",
      status: "available",
      windows: [
        { id: "primary", durationSeconds: 18000, remainingPct: a },
        { id: "weekly", durationSeconds: 604800, remainingPct: b },
      ],
    },
  ],
});
test("Codex low window stops new sends; missing or stale is explicit", () => {
  const s = base();
  assert.match(evaluate(s, usage(20, 90)).reason, /5h/);
  assert.match(evaluate(s, usage(90, 9)).reason, /Weekly/);
  assert.equal(evaluate(s, usage(undefined, 90)).reason, "");
  assert.match(evaluate(s, usage(undefined, 90)).summary, /未知/);
  s.strictQuota = true;
  assert.match(evaluate(s, usage(undefined, 90)).reason, /未知/);
  assert.match(evaluate(s, usage(90, 90), Date.now() + 700000).reason, /10/);
  s.reserve5 = "0";
  assert.equal(evaluate(s, usage(0, 11)).reason, "");
});
test("guard scopes cache to target host and ignores non Codex", async () => {
  const s = base(),
    check = guard();
  let reads = 0;
  const api = { providers: { listUsage: async () => usage(++reads === 1 ? 55 : 1, 50) } };
  for (const key of ["desktop", "desktop", "debian"])
    await check(s, key, "codex/gpt-6.3-astra", api, () => {});
  await check(s, "mac", "claude", api, () => {});
  assert.equal(reads, 2);
  assert.equal(s.hold, "paused");
  assert.match(s.notice, /debian/);
});
test("quota pause blocks both parallel agent sends before changing job state", async () => {
  const { Controller } = require("./shared/runtime"),
    { fresh, begin } = require("./shared/campaign");
  const s = fresh("workspace");
  s.task = "test";
  begin(s);
  for (const key of ["lead", "scout", "reviewer"])
    s.sessions.push({ key, server: "", agent: key, cost: null });
  let sent = 0;
  const api = {
    providers: { listUsage: async () => usage(19, 80) },
    agents: {
      ref: () => ({
        send: async () => {
          sent++;
        },
      }),
    },
  };
  const check = guard();
  const ctl = new Controller(
    s,
    {
      workspace: "workspace",
      online: [],
      api: () => api,
      beforeDispatch: (key, m) => check(s, key, m, api, () => {}),
    },
    () => {},
  );
  await ctl.tick();
  assert.equal(sent, 0);
  assert.equal(s.hold, "paused");
  assert.ok(s.jobs.every((j) => j.status === "new"));
  s.reserve5 = "15";
  ctl.resume();
  await ctl.tick();
  assert.equal(sent, 2);
  assert.ok(s.jobs.every((j) => j.status === "waiting"));
});
