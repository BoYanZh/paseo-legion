const test = require("node:test");
const assert = require("node:assert/strict");
require("./test-loader.cjs")();
const { fresh, begin, job } = require("./shared/campaign");
const { watch } = require("./server/watch");

function fixture() {
  const s = fresh("w1");
  s.task = "verify behavior";
  begin(s);
  s.id = "campaign-1";
  s.started = Date.now();
  s.lastProgress = s.started;
  s.sessions.push({
    key: "lead",
    server: "",
    workspace: "w1",
    agent: "lead-agent",
    branch: "",
    cwd: "/",
    creating: false,
    cost: null,
  });
  const sent = [];
  return {
    s,
    meta: {},
    sent,
    server: {
      notifications: {
        send: async (n) => (sent.push(n), { status: "sent", notificationId: "n1" }),
      },
    },
  };
}

test("sends approval and completed research once with an agent deep link", async () => {
  const f = fixture();
  f.s.phase = "approval";
  const save = () => {};
  await watch(f.server, { s: f.s }, f.meta, "requester-agent", save);
  await watch(f.server, { s: f.s }, f.meta, "requester-agent", save);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.sent[0].open, { type: "agent", agentId: "requester-agent" });
  f.s.phase = "discussion";
  f.s.reports.push("Final research summary");
  await watch(f.server, { s: f.s }, f.meta, "requester-agent", save);
  await watch(f.server, { s: f.s }, f.meta, "requester-agent", save);
  assert.equal(f.sent.length, 2);
});

test("notifies permission and question waits and points at the affected agent", async () => {
  const f = fixture();
  const j = job("a", "change code");
  j.status = "waiting";
  j.message = "msg-1";
  j.permission = true;
  j.question = "Which option?";
  f.s.jobs = [j];
  f.s.sessions.push({
    key: "a",
    server: "",
    workspace: "w2",
    agent: "worker-agent",
    branch: "",
    cwd: "/",
    creating: false,
    cost: null,
  });
  await watch(f.server, { s: f.s }, f.meta, "requester-agent", () => {});
  assert.equal(f.sent.length, 2);
  assert.ok(f.sent.every((n) => n.open.agentId === "worker-agent"));
});

test("marks stalled work and notifies once without resending it", async () => {
  const f = fixture();
  const j = job("a", "change code");
  j.status = "sending";
  j.message = "msg-1";
  f.s.jobs = [j];
  f.s.started = Date.now() - 181_000;
  f.s.lastProgress = f.s.started;
  await watch(f.server, { s: f.s }, f.meta, "", () => {});
  await watch(f.server, { s: f.s }, f.meta, "", () => {});
  assert.equal(f.s.stall, true);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].body, /不会自动重发/);
});

test("reports a terminal controller failure", async () => {
  const f = fixture();
  f.s.hold = "error";
  f.s.notice = "connection lost";
  f.s.log.unshift("time connection lost");
  await watch(f.server, { s: f.s }, f.meta, "", () => {});
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].title, /错误/);
});
