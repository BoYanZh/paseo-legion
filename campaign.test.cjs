const test = require("node:test"),
  assert = require("node:assert/strict");
require("./test-loader.cjs")();
const {
  fresh,
  begin,
  advance,
  approve,
  campaign,
  batch,
  job,
  rework,
} = require("./shared/campaign");
const { Controller } = require("./client/runtime");
function finish(s, ...results) {
  s.jobs.forEach((j, i) =>
    Object.assign(j, {
      status: "done",
      result: results[i] ?? "report",
      turn: j.message,
    })
  );
  advance(s);
}
const fail = JSON.stringify({ verdict: "rework", findings: "fix tests" });
const pass = JSON.stringify({ verdict: "approve", findings: "ok" });
function pincer() {
  const s = fresh("local");
  Object.assign(s, {
    mode: "code",
    formation: "pincer",
    task: "test",
    commands: "npm test",
  });
  begin(s);
  finish(s);
  finish(
    s,
    JSON.stringify({
      rounds: [
        {
          title: "feature",
          tasks: ["a", "b"].map((memberId) => ({
            memberId,
            what: "implement " + memberId,
            area: memberId,
          })),
        },
      ],
      conflicts: [],
    })
  );
  assert.equal(s.phase, "approval");
  approve(s);
  for (const key of ["a", "b"])
    s.sessions.push({
      key,
      agent: key,
      server: "",
      workspace: key,
      cwd: "/" + key,
      branch: "legion-" + key,
      creating: false,
      cost: null,
    });
  finish(s);
  return s;
}
test("pincer retries every rejected owner, persists through recovery, blocks until all reviewed", () => {
  let s = pincer();
  s.checked = ["a", "b"];
  s.checks = ["通过 a #0 npm test", "通过 b #0 npm test"];
  finish(s, fail, fail);
  assert.deepEqual(
    s.jobs.map((j) => j.who),
    ["a", "b"]
  );
  assert.deepEqual(s.checked, []);
  assert.deepEqual(s.checks, []);
  s = campaign.parse(JSON.parse(JSON.stringify(s)));
  finish(s);
  assert.deepEqual(
    s.jobs.map((j) => j.target),
    ["review-a", "review-b"]
  );
  s.jobs[0].status = "done";
  s.jobs[0].result = pass;
  advance(s);
  assert.equal(s.phase, "review");
  finish(s, pass, fail);
  assert.deepEqual(
    s.jobs.map((j) => j.who),
    ["b"]
  );
  finish(s);
  assert.equal(s.phase, "review");
  finish(s, pass);
  assert.equal(s.phase, "check");
});
test("acceptance repair clears earlier successes for affected worktree only", () => {
  const s = pincer();
  finish(s, pass, pass);
  s.checked = ["a", "b"];
  s.checks = ["通过 a #0 npm test", "通过 b #0 npm test"];
  rework(s, "b", "failed command");
  assert.deepEqual(s.checked, ["a"]);
  assert.deepEqual(s.checks, ["通过 a #0 npm test"]);
  finish(s);
  finish(s, pass);
  assert.equal(s.phase, "check");
});
test("malformed review cannot approve", () => {
  const s = pincer();
  assert.throws(() => finish(s, pass, "fine"), /格式/);
  assert.equal(s.phase, "review");
});
test("read-only automatic summary, recovery, one directive and pause", async () => {
  const s = fresh("local");
  s.task = "research";
  begin(s);
  const sends = [],
    created = [],
    inbox = {};
  const api = {
    workspaces: {
      ref: () => ({
        agents: {
          create: async (o) => {
            created.push(o);
            return { id: o.title };
          },
        },
      }),
    },
    agents: {
      ref: (id) => ({
        send: async (text, { messageId }) => {
          sends.push(messageId);
          inbox[id] = { turnId: messageId, text: "answer" };
        },
        refresh: async () => ({ agent: { status: "idle" } }),
        timeline: {
          refetch: async () => {
            const { turnId, text } = inbox[id];
            return {
              entries: [
                {
                  turnId,
                  item: { type: "user_message", clientMessageId: turnId },
                },
                {
                  turnId,
                  item: {
                    type: "assistant_message",
                    text,
                    messageId: "answer-" + turnId,
                  },
                },
              ],
            };
          },
        },
      }),
    },
  };
  const net = { api: () => api, online: [], workspace: "local" };
  let c = new Controller(s, net, () => {});
  await Promise.all([c.tick(), c.tick()]);
  assert.equal(created.length, 3);
  assert.equal(sends.length, 2);
  c = new Controller(
    campaign.parse(JSON.parse(JSON.stringify(s))),
    net,
    () => {}
  );
  await c.tick();
  await c.tick();
  await c.tick();
  assert.equal(c.s.phase, "discussion");
  assert.equal(sends.length, 3);
  const id = c.s.sessions.find((t) => t.key === "lead").agent;
  inbox[id] = {
    turnId: "manual",
    text: 'LEGION: {"kind":"investigate","instructions":"more"}',
  };
  await c.tick();
  assert.equal(c.s.phase, "follow");
  c.s.hold = "paused";
  await c.tick();
  assert.equal(sends.length, 3);
  c.resume();
  await c.tick();
  await c.tick();
  await c.tick();
  await c.tick();
  await c.tick();
  assert.equal(sends.length, 5);
  assert.equal(new Set(sends).size, 5);
  assert.equal(created.length, 3);
});
test("end-to-end isolated development: approval, dual review, failed acceptance, rerun and one win", async () => {
  const s = fresh("home");
  Object.assign(s, {
    mode: "code",
    task: "build",
    formation: "pincer",
    commands: "first\nsecond",
  });
  const sent = {},
    checks = [],
    trees = [],
    created = [];
  const workspaces = new Map([["home", "main"]]);
  const api = {
    workspaces: {
      ref(id) {
        const directory = "/" + id;
        return {
          directory,
          id,
          refresh: async () => ({
            workspaceDirectory: directory,
            branch: workspaces.get(id),
          }),
          agents: {
            create: async (o) => {
              created.push([id, o]);
              return { id: o.idempotencyKey };
            },
          },
          terminals: {
            create: async () => {
              let out;
              return {
                write(script) {
                  const marker = script.match(/__LEGION_EXIT_[a-z0-9_]+_/i)[0];
                  checks.push([
                    id,
                    script.includes("first") ? "first" : "second",
                  ]);
                  out = marker + (checks.length === 2 ? 1 : 0) + "__";
                },
                capture: async () => ({ lines: [out] }),
                kill: async () => {},
              };
            },
          },
        };
      },
      create: async ({ source }) => {
        trees.push(source);
        workspaces.set(source.branchName, source.branchName);
        return api.workspaces.ref(source.branchName);
      },
    },
    agents: {
      ref: (id) => ({
        refresh: async () => ({
          agent: { status: "idle", lastUsage: { totalCostUsd: 0.08 } },
        }),
        send: async (text, { messageId }) => {
          const answer = text.includes("仅输出 JSON")
            ? JSON.stringify({
                rounds: [
                  {
                    title: "work",
                    tasks: ["a", "b"].map((memberId) => ({
                      memberId,
                      what: "do " + memberId,
                    })),
                  },
                ],
              })
            : text.includes("严格返回 JSON")
            ? pass
            : "ok";
          sent[id] = { messageId, answer };
        },
        timeline: {
          refetch: async () => {
            const { messageId, answer } = sent[id];
            return {
              entries: [
                {
                  turnId: messageId,
                  item: { type: "user_message", messageId },
                },
                {
                  turnId: messageId,
                  item: { type: "assistant_message", text: answer },
                },
              ],
            };
          },
        },
      }),
    },
  };
  const c = new Controller(
    s,
    { api: () => api, online: [], workspace: "home" },
    () => {}
  );
  begin(s);
  for (let i = 0; i < 6; i++) await c.tick();
  assert.equal(s.phase, "approval", s.notice);
  assert.equal(trees.length, 0);
  approve(s);
  for (let i = 0; i < 32 && s.phase !== "discussion"; i++) {
    await c.tick();
    assert.equal(s.hold, "", s.notice);
  }
  assert.equal(s.phase, "discussion", s.notice);
  assert.equal(trees.length, 2);
  assert.equal(created.filter(([id]) => id === "home").length, 2);
  assert.deepEqual(
    checks.map((x) => x[1]),
    ["first", "second", "first", "second", "first", "second"]
  );
  assert.equal(s.won, true);
  assert.deepEqual(
    s.team.map((m) => m.wins),
    [1, 1, 1, 1, 1]
  );
});
test("deadline interrupts running turns, persists stop and never restarts when restored", async () => {
  const s = fresh("w");
  s.task = "deadline";
  begin(s);
  s.sessions = [
    {
      key: "scout",
      agent: "a",
      workspace: "w",
      server: "",
      branch: "",
      cwd: "",
      creating: false,
      cost: null,
    },
  ];
  s.started -= 3600001;
  let interrupts = 0,
    withdrawals = 0;
  const api = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { status: "running" } }),
        queue: {
          list: async () => ({ items: [{ id: s.jobs[0].message }] }),
          withdraw: async () => withdrawals++,
        },
        reload: async () => {
          interrupts++;
          return { agent: { status: "idle" } };
        },
      }),
    },
  };
  const net = { api: () => api, online: [], workspace: "w" };
  await new Controller(s, net, () => {}).tick();
  assert.equal(s.hold, "stopped");
  await new Controller(
    campaign.parse(JSON.parse(JSON.stringify(s))),
    net,
    () => {}
  ).tick();
  assert.equal(interrupts, 1);
  assert.equal(withdrawals, 1);
});
test("plugin scheduler continues with no panel listeners, reattaches once, closes with tab", async () => {
  const { CampaignScheduler } = require("./client/scheduler");
  let tabs = [{ id: "panel" }, { id: "conversation" }],
    onLayout,
    last,
    notifications = 0;
  const scheduler = new CampaignScheduler({
    workspaceLayout: () => ({
      get: () => ({ tabs }),
      subscribe: (fn) => {
        onLayout = fn;
        return () => {
          onLayout = null;
        };
      },
    }),
  });
  try {
    const s = fresh("home");
    s.task = "test";
    begin(s);
    s.sessions.push({
      key: "lead",
      agent: "commander",
      workspace: "home",
      server: "",
      cost: null,
      branch: "",
      cwd: "",
      creating: false,
    });
    for (const j of s.jobs)
      Object.assign(j, { status: "done", result: "evidence", turn: j.message });
    s.hold = "paused";
    const sends = [];
    const net = {
      workspace: "home",
      online: [],
      api: () => ({
        agents: {
          ref: () => ({
            send: async (text, opts) => sends.push(opts.messageId),
          }),
        },
      }),
    };
    const run = scheduler.get("home", "panel", s, net, (v) => (last = v));
    const unmount = run.watch(() => notifications++);
    unmount();
    run.ctl.resume();
    onLayout();
    await run.pulse();
    assert.equal(last.phase, "summary");
    await run.pulse();
    assert.equal(sends.length, 1);
    assert.equal(notifications, 0);
    assert.equal(
      scheduler.get("home", "panel", s, net, () => {}),
      run
    );
    tabs = [{ id: "conversation" }];
    onLayout();
    assert.equal(run.ctl.disposed, true);
    assert.equal(onLayout, null);
    await run.pulse();
    assert.equal(sends.length, 1);
  } finally {
    scheduler.dispose();
  }
});
test("placement filters unavailable models, includes sibling reservations and falls back explicitly", () => {
  const { choose } = require("./client/placement");
  const s = fresh("home");
  s.task = "test";
  begin(s);
  const local = {
    server: "",
    workspace: "home",
    available: true,
    active: 1,
    reason: "",
  };
  const remote = { ...local, server: "Mac", workspace: "remote", active: 0 };
  assert.equal(choose(s, [local, remote]).server, "Mac");
  s.sessions.push({ key: "scout", server: "Mac" });
  assert.equal(choose(s, [local, remote]).server, "");
  assert.equal(choose(s, [local, { ...remote, available: false }]).server, "");
  assert.match(
    choose(s, [{ ...local, active: null, available: null }]).details,
    /回退/
  );
  assert.throws(() => choose(s, [{ ...local, available: false }]), /没有可用/);
});
test("usage budget freezes subsequent summary and restoring cannot spend again", async () => {
  const s = fresh("local");
  s.task = "budget";
  s.budget = "1";
  begin(s);
  s.sessions.push(
    ...["lead", "scout", "reviewer"].map((key) => ({
      key,
      server: "",
      workspace: "local",
      agent: key,
      cost: null,
      branch: "",
      cwd: "",
      creating: false,
    }))
  );
  for (const j of s.jobs) j.status = "waiting";
  const api = {
    agents: {
      ref: (id) => ({
        refresh: async () => ({
          agent: { status: "idle", lastUsage: { totalCostUsd: 0.6 } },
        }),
        queue: { list: async () => ({ items: [] }) },
        timeline: {
          refetch: async () => ({
            entries: [
              {
                turnId: id,
                item: {
                  type: "user_message",
                  messageId: s.jobs.find((j) => j.target === id).message,
                },
              },
              {
                turnId: id,
                item: { type: "assistant_message", text: "ready" },
              },
            ],
          }),
        },
      }),
    },
  };
  const c = new Controller(
    s,
    { api: () => api, online: [], workspace: "local" },
    () => {}
  );
  await c.tick();
  assert.equal(s.hold, "stopped");
  assert.equal(s.phase, "scout");
  assert.throws(() => c.resume(), /预算/);
});
test("disconnected send already delivered reconciles on restore without re-enqueue", async () => {
  const s = fresh("local");
  s.task = "recover";
  s.mode = "code";
  begin(s);
  let sends = 0;
  const api = {
    workspaces: {
      ref: () => ({
        agents: { create: async (o) => ({ id: o.idempotencyKey }) },
      }),
    },
    agents: {
      ref: () => ({
        send: async () => {
          sends++;
          throw Error("response lost");
        },
        refresh: async () => ({ agent: { status: "idle" } }),
        timeline: {
          refetch: async () => ({
            entries: [
              {
                turnId: "t",
                item: {
                  type: "user_message",
                  clientMessageId: s.jobs[0].message,
                },
              },
              {
                turnId: "t",
                item: { type: "assistant_message", text: "evidence" },
              },
            ],
          }),
        },
      }),
    },
  };
  const net = { api: () => api, online: [], workspace: "local" };
  await new Controller(s, net, () => {}).tick();
  assert.equal(s.hold, "error");
  const c = new Controller(
    campaign.parse(JSON.parse(JSON.stringify(s))),
    net,
    () => {}
  );
  c.resume();
  await c.tick();
  assert.equal(sends, 1);
  assert.equal(c.s.phase, "plan");
});
test("real controller auto-selects same remote across daemon-local IDs and rejects branch mismatch", async () => {
  async function scenario(branch, model = "gpt-6.3-astra") {
    const s = fresh("local");
    s.task = "placement";
    s.mode = "code";
    s.team[1].auto = true;
    begin(s);
    const visits = [];
    const api = (server) => {
      const source = {
        id: server ? "remote" : "local",
        projectId: server ? "prj_B" : "prj_A",
        project: { projectKey: "remote:example.com/org/repo#subdir:src" },
        workspaceDirectory: server ? "/src" : "/pc",
        workspaceKind: "local_checkout",
        branch: server ? branch : "main",
      };
      return {
        workspaces: {
          list: async () => ({ entries: [source] }),
          ref: (id) => ({
            refresh: async () => source,
            agents: {
              create: async (o) => {
                visits.push([server, id]);
                return { id: o.idempotencyKey };
              },
            },
          }),
        },
        agents: {
          list: async () => ({
            entries: server ? [] : [{ agent: { status: "running" } }],
            pageInfo: { hasMore: false },
          }),
          ref: () => ({ send: async () => {} }),
        },
        providers: {
          listAvailable: async () => ({
            providers: [{ provider: "codex", available: true }],
          }),
          listModels: async () => ({
            models: [{ id: server ? model : "gpt-6.3-astra" }],
          }),
        },
      };
    };
    await new Controller(
      s,
      { api, workspace: "local", online: ["mac"] },
      () => {}
    ).tick();
    assert.equal(s.hold, "", s.notice);
    return visits;
  }
  assert.deepEqual(await scenario("main"), [
    ["", "local"],
    ["mac", "remote"],
  ]);
  assert.deepEqual(await scenario("other"), [
    ["", "local"],
    ["", "local"],
  ]);
  assert.deepEqual(await scenario("main", "wrong"), [
    ["", "local"],
    ["", "local"],
  ]);
});
const {
  orders,
  answer,
  debrief,
  victory,
  prompt,
} = require("./shared/campaign");
test("review map records both owners, manual debrief resets all commands without awarding a second win", () => {
  const s = pincer();
  finish(s, pass, fail);
  assert.deepEqual(s.reviewed, ["0:a"]);
  assert.deepEqual(s.rejected, ["0:b"]);
  finish(s);
  finish(s, pass);
  assert.deepEqual(s.reviewed, ["0:a", "0:b"]);
  assert.deepEqual(s.rejected, []);
  s.checked = ["a", "b"];
  s.checks = ["通过 a #0 npm test", "通过 b #0 npm test"];
  victory(s);
  finish(s, "all good");
  assert.equal(s.phase, "discussion");
  debrief(s);
  assert.deepEqual(s.checked, []);
  assert.deepEqual(s.checks, []);
  assert.equal(s.won, false);
  victory(s);
  finish(s, "all good");
  assert.equal(s.team.find((x) => x.key === "a").wins, 1);
  for (const phase of ["closed", "approval", "work", "review"]) {
    s.phase = phase;
    assert.throws(() => debrief(s));
  }
  s.phase = "discussion";
  s.hold = "stopped";
  assert.throws(() => debrief(s));
  assert.throws(() => orders(s, "a", "edit"));
});
test("member replacement keeps isolated worktree and never resumes a stopped campaign", async () => {
  const s = pincer();
  finish(s, pass, fail);
  const target = s.sessions.find((t) => t.key === "b");
  const before = target.workspace;
  const c = new Controller(
    s,
    {
      api: () => ({
        agents: {
          ref: () => ({
            refresh: async () => ({ agent: { status: "idle" } }),
            queue: { list: async () => ({ items: [] }) },
          }),
        },
      }),
      workspace: "local",
      online: [],
    },
    () => {}
  );
  await c.changeMember("b");
  assert.equal(s.hold, "paused");
  assert.equal(s.withdrawn[0], "b");
  assert.equal(target.agent, "");
  assert.throws(() => c.resume(), /补位/);
  s.hold = "stopped";
  await c.changeMember("b", "codex/test");
  assert.equal(s.hold, "stopped");
  assert.equal(s.withdrawn.length, 0);
  assert.equal(target.workspace, before);
  assert.equal(target.branch, "legion-b");
  assert.equal(
    s.sessions.filter((t) => t.key.startsWith("retired-")).length,
    1
  );
  await c.tick();
  assert.equal(target.agent, "");
});
test("unconfirmed cancellation never replaces a writer", async () => {
  const s = pincer();
  finish(s, fail, pass);
  const c = new Controller(
    s,
    {
      api: () => ({
        agents: {
          ref: () => ({
            refresh: async () => {
              throw Error("offline");
            },
          }),
        },
      }),
      workspace: "home",
      online: [],
    },
    () => {}
  );
  await assert.rejects(() => c.changeMember("a", "other/provider"), /offline/);
  assert.equal(s.hold, "paused");
  assert.equal(s.sessions.find((t) => t.key === "a").agent, "a");
});
test("question blocks progress; answer uses new id and same target; stall does not send; support remains read-only", async () => {
  const s = fresh("home");
  s.mode = "code";
  s.task = "query";
  begin(s);
  const sends = [];
  const api = {
    workspaces: {
      ref: () => ({
        agents: { create: async (o) => ({ id: o.idempotencyKey }) },
      }),
    },
    agents: {
      ref: () => ({
        send: async (text, { messageId }) => sends.push({ text, messageId }),
        refresh: async () => ({ agent: { status: "idle" } }),
        timeline: {
          refetch: async () => ({
            entries: [
              {
                turnId: "q",
                item: { type: "user_message", messageId: sends[0].messageId },
              },
              {
                turnId: "q",
                item: { type: "assistant_message", text: "LEGION_ASK: 目录？" },
              },
            ],
          }),
        },
      }),
    },
  };
  const c = new Controller(
    s,
    { api: () => api, workspace: "home", online: [] },
    () => {}
  );
  await c.tick();
  await c.tick();
  assert.equal(s.jobs[0].question, "目录？");
  assert.equal(s.phase, "scout");
  s.lastProgress = Date.now() - 181000;
  await c.tick();
  assert.equal(s.stall, true);
  assert.equal(sends.length, 1);
  answer(s, s.jobs[0], "src");
  await c.tick();
  assert.match(sends[1].text, /src/);
  assert.notEqual(sends[1].messageId, sends[0].messageId);
  orders(s, "a", "assist", true);
  assert.equal(s.support[0].who, "scout");
  assert.match(prompt(s, s.support[0]), /只读/);
  assert.throws(() => orders(s, "a", "start early"));
  s.hold = "stopped";
  assert.throws(() => orders(s, "scout", "more", true));
  const closed = fresh("home");
  closed.phase = "closed";
  await new Controller(closed, c.net, () => {}).tick();
  assert.equal(sends.length, 2);
});
test("permission stays centralized, explicit support joins summary, no work created before approval", async () => {
  const s = fresh("home");
  s.task = "research";
  begin(s);
  orders(s, "reviewer", "cross-check", true);
  let permission = true;
  const messages = new Map(),
    sent = [];
  const api = {
    workspaces: {
      ref: () => ({
        agents: { create: async (o) => ({ id: o.idempotencyKey }) },
      }),
    },
    agents: {
      ref: (id) => ({
        send: async (text, { messageId }) => {
          sent.push(text);
          messages.set(id, messageId);
        },
        refresh: async () => ({
          agent:
            permission && id.endsWith("-scout")
              ? {
                  status: "running",
                  requiresAttention: true,
                  attentionReason: "permission",
                }
              : { status: "idle" },
        }),
        timeline: {
          refetch: async () => ({
            entries: [
              {
                turnId: id,
                item: {
                  type: "user_message",
                  clientMessageId: messages.get(id),
                },
              },
              {
                turnId: id,
                item: {
                  type: "assistant_message",
                  text: id.includes("reserve-") ? "reserve-evidence" : "report",
                },
              },
            ],
          }),
        },
      }),
    },
  };
  const ctl = new Controller(
    s,
    { api: () => api, online: [], workspace: "home" },
    () => {}
  );
  await ctl.tick();
  await ctl.tick();
  assert.equal(s.jobs[0].permission, true);
  assert.equal(s.phase, "scout");
  assert.equal(sent.length, 3);
  permission = false;
  await ctl.tick();
  await ctl.tick();
  assert.equal(s.phase, "summary");
  assert.equal(sent.length, 4);
  assert.match(sent[3], /reserve-evidence/);
  assert.equal(
    s.sessions.some((t) => t.branch),
    false
  );
});
test("member-specific supplemental order never skips review or changes worktree", () => {
  const s = pincer();
  finish(s, pass, fail);
  const old = s.jobs[0];
  orders(s, "b", "verify edge case");
  assert.equal(old.extra, "verify edge case");
  assert.equal(s.phase, "work");
  assert.equal(s.jobs.length, 1);
  assert.equal(s.jobs[0].target, "b");
  assert.throws(() => orders(s, "b", "again"), /待执行/);
  const readOnly = fresh("local");
  readOnly.phase = "discussion";
  assert.throws(() => orders(readOnly, "a", "write file"), /已批准/);
});
test("new squads default to Auto-review and preserve explicit choices", () => {
  const squad = fresh("default");
  assert.equal(squad.codexMode, "auto-review");
  squad.codexMode = "full-access";
  assert.equal(fresh("existing", squad).codexMode, "full-access");
});
