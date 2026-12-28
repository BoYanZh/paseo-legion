const assert = require("node:assert/strict");
require("./test-loader.cjs")();
const mod = require("./shared/transport");
const { createIdleAgent, readCompletedTurn, selectProjectWorkspace, sendOnce } = mod;

function mockApi({
  status = "idle",
  pendingPermissions = [],
  lastUsage,
  pages = [],
  workspaces = [],
} = {}) {
  const calls = { create: [], send: [], refresh: 0, timeline: [], list: [] };
  const api = {
    workspaces: {
      ref: (id) => ({
        agents: {
          create: async (options) => {
            calls.create.push({ id, options });
            return { id: "agent-1" };
          },
        },
      }),
      list: async (options) => {
        calls.list.push(options);
        return { entries: workspaces };
      },
    },
    agents: {
      ref: (id) => ({
        send: async (text, options) => calls.send.push({ id, text, options }),
        refresh: async () => {
          calls.refresh++;
          return {
            agent: {
              status,
              pendingPermissions,
              requiresAttention: false,
              attentionReason: null,
              lastUsage,
            },
          };
        },
        timeline: {
          refetch: async (options) => {
            calls.timeline.push(options);
            return pages.shift() ?? { entries: [] };
          },
        },
      }),
    },
  };
  return { api, calls };
}

async function main() {
  const pending = mockApi({ status: "running", pendingPermissions: [{ id: "req" }] });
  assert.equal((await readCompletedTurn(pending.api, "b")).status, "permission");
  {
    const { api, calls } = mockApi();
    assert.equal(
      await createIdleAgent(api, "workspace-a", {
        provider: "codex/model",
        codexMode: "full-access",
        title: "Legion · Commander",
        idempotencyKey: "battle-1:commander",
      }),
      "agent-1",
    );
    assert.equal(calls.create.length, 1);
    assert.equal(calls.create[0].options.config.modeId, "full-access");
    await createIdleAgent(api, "other", {
      provider: "claude/model",
      codexMode: "full-access",
      title: "other",
      idempotencyKey: "other",
    });
    assert.equal(calls.create[1].options.config.modeId, undefined);
    await createIdleAgent(api, "default", {
      provider: "codex/model",
      codexMode: "auto",
      title: "default",
      idempotencyKey: "default",
    });
    assert.equal(calls.create[2].options.config.modeId, "auto");
    assert.equal(calls.create[0].options.idempotencyKey, "battle-1:commander");
    assert.equal("prompt" in calls.create[0].options, false);
  }

  {
    const { api, calls } = mockApi();
    await sendOnce(api, "agent-1", "reports", "legion:turn-1:summary");
    assert.deepEqual(calls.send[0].options, {
      messageId: "legion:turn-1:summary",
      activeTurnBehavior: "queue",
    });
  }

  {
    const entries = [
      {
        turnId: "turn-a",
        item: { type: "user_message", text: "old", messageId: "old-request" },
      },
      {
        turnId: "turn-a",
        item: {
          type: "assistant_message",
          text: "old answer",
          messageId: "old-answer",
        },
      },
      {
        turnId: "turn-b",
        item: { type: "user_message", text: "new", messageId: "request-2" },
      },
      {
        turnId: "turn-b",
        item: {
          type: "assistant_message",
          text: "new answer",
          messageId: "answer-2",
        },
      },
    ];
    const { api } = mockApi({
      pages: [{ entries, hasOlder: false, startCursor: null }],
      lastUsage: { totalCostUsd: 0.04 },
    });
    const result = await readCompletedTurn(api, "agent-1", "request-2");
    assert.deepEqual(result, {
      status: "idle",
      text: "new answer",
      messageId: "answer-2",
      turnId: "turn-b",
      costUsd: 0.04,
      usageKnown: true,
      usage: { totalCostUsd: 0.04 },
    });
  }

  {
    const older = [
      {
        turnId: "turn-a",
        item: {
          type: "user_message",
          text: "question",
          messageId: "older-request",
        },
      },
      {
        turnId: "turn-a",
        item: {
          type: "assistant_message",
          text: "older answer",
          messageId: "older-answer",
        },
      },
    ];
    const latest = [
      {
        turnId: "turn-b",
        item: {
          type: "user_message",
          text: "follow-up",
          messageId: "latest-request",
        },
      },
      {
        turnId: "turn-b",
        item: {
          type: "assistant_message",
          text: "latest answer",
          messageId: "latest-answer",
        },
      },
    ];
    const { api, calls } = mockApi({
      pages: [
        {
          entries: latest,
          hasOlder: true,
          startCursor: { epoch: "epoch-1", seq: 3 },
        },
        {
          entries: older,
          hasOlder: false,
          startCursor: { epoch: "epoch-1", seq: 1 },
        },
      ],
      lastUsage: { totalCostUsd: 0.08 },
    });
    const result = await readCompletedTurn(api, "agent-1", "older-request");
    assert.deepEqual(result, {
      status: "idle",
      text: "older answer",
      messageId: "older-answer",
      turnId: "turn-a",
      costUsd: null,
      usageKnown: false,
      usage: null,
    });
    assert.equal(calls.timeline.length, 2);
    assert.equal(calls.timeline[1].direction, "before");
    assert.equal(calls.timeline[1].cursor.seq, 3);
  }

  {
    const { api } = mockApi({
      pages: [
        {
          entries: [
            {
              turnId: "turn-c",
              item: {
                type: "user_message",
                text: "prompt",
                clientMessageId: "client-3",
              },
            },
            {
              turnId: "turn-c",
              item: { type: "assistant_message", text: "answer without id" },
            },
          ],
          hasOlder: false,
          startCursor: null,
        },
      ],
    });
    const result = await readCompletedTurn(api, "agent-1");
    assert.equal(result.turnId, "turn-c");
    assert.equal(result.messageId, null);
    assert.equal(result.usageKnown, false);
    assert.equal(result.costUsd, null);
  }

  {
    const { api } = mockApi({ status: "running", pages: [] });
    const result = await readCompletedTurn(api, "agent-1");
    assert.equal(result.status, "running");
    assert.equal(result.text, "");
  }

  {
    const project = (
      branch,
      workspaceKind = "local_checkout",
      projectKey = "remote:github.com/acme/repo",
    ) => ({
      projectId: "host-local-random-id",
      project: { projectKey, checkout: { currentBranch: branch } },
      branch,
      workspaceKind,
    });
    const local = mockApi({
      workspaces: [{ id: "w-local", ...project("feature") }],
    });
    const remote = mockApi({
      workspaces: [{ id: "w-remote", ...project("feature") }],
    });
    const selected = await selectProjectWorkspace(
      [
        { serverId: "local", api: local.api },
        { serverId: "remote", api: remote.api },
      ],
      {
        projectKey: "remote:github.com/acme/repo",
        branch: "feature",
        workspaceKind: "local_checkout",
      },
      "remote",
    );
    assert.deepEqual(selected, { serverId: "remote", workspaceId: "w-remote" });
    assert.deepEqual(remote.calls.list[0], undefined);
  }

  {
    const { api } = mockApi({
      workspaces: [
        {
          id: "same-name-different-repo",
          name: "repo",
          projectId: "host-local-random-id",
          branch: "feature",
          workspaceKind: "local_checkout",
          project: {
            projectKey: "remote:github.com/acme/other-repo",
            checkout: { currentBranch: "feature" },
          },
        },
        {
          id: "wrong-branch",
          projectId: "other-random-id",
          branch: "main",
          workspaceKind: "local_checkout",
          project: {
            projectKey: "remote:github.com/acme/repo",
            checkout: { currentBranch: "main" },
          },
        },
        {
          id: "wrong-worktree",
          projectId: "third-random-id",
          branch: "feature",
          workspaceKind: "worktree",
          project: {
            projectKey: "remote:github.com/acme/repo",
            checkout: { currentBranch: "feature" },
          },
        },
      ],
    });
    const selected = await selectProjectWorkspace([{ serverId: "remote", api }], {
      projectKey: "remote:github.com/acme/repo",
      branch: "feature",
      workspaceKind: "local_checkout",
    });
    assert.equal(selected, null);
  }

  {
    const { api } = mockApi({
      workspaces: [
        {
          id: "local-only",
          projectId: "local-project-id",
          branch: "feature",
          workspaceKind: "local_checkout",
          project: {
            projectKey: "host:machine-a:C:/repo",
            checkout: { currentBranch: "feature" },
          },
        },
      ],
    });
    const selected = await selectProjectWorkspace([{ serverId: "machine-a", api }], {
      projectKey: "host:machine-a:C:/repo",
      branch: "feature",
      workspaceKind: "local_checkout",
    });
    assert.equal(selected, null);
  }

  console.log("transport tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
