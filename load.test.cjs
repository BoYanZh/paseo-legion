const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const source = fs.readFileSync("shared/load.ts", "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const mod = {};
new Function("require", "exports", output)(require, mod);

function mockApi({
  workspace = {
    workspaceDirectory: "/workspace/repo",
    projectRootPath: "/workspace/repo",
  },
  pages = [],
  providers = [{ provider: "codex", available: true, error: null }],
  availabilityError = null,
  models = [{ id: "gpt-6.3-astra", aliases: [], isSelectable: true }],
  modelsError = null,
  listAvailableError = null,
} = {}) {
  const calls = {
    agentList: [],
    workspaceRefresh: [],
    listAvailable: 0,
    listModels: [],
  };
  const api = {
    agents: {
      list: async (options) => {
        calls.agentList.push(options);
        return (
          pages.shift() ?? {
            entries: [],
            pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
          }
        );
      },
    },
    workspaces: {
      ref: (id) => ({
        refresh: async () => {
          calls.workspaceRefresh.push(id);
          if (workspace instanceof Error) throw workspace;
          return workspace;
        },
      }),
    },
    providers: {
      listAvailable: async () => {
        calls.listAvailable++;
        if (listAvailableError) throw listAvailableError;
        return { providers, error: availabilityError };
      },
      listModels: async (provider, options) => {
        calls.listModels.push({ provider, options });
        if (modelsError) throw modelsError;
        return { provider, models, error: null };
      },
    },
  };
  return { api, calls };
}

async function main() {
  {
    const { api, calls } = mockApi({
      pages: [
        {
          entries: [
            { agent: { status: "running", backgroundWork: { count: 0 } } },
            { agent: { status: "idle", backgroundWork: { count: 1 } } },
          ],
          pageInfo: { hasMore: true, nextCursor: "page-2", prevCursor: null },
        },
        {
          entries: [
            { agent: { status: "idle", backgroundWork: { count: 0 } } },
            { agent: { status: "error", backgroundWork: { count: 0 } } },
          ],
          pageInfo: { hasMore: false, nextCursor: null, prevCursor: "page-1" },
        },
      ],
    });
    const result = await mod.probe(api, "ws-selected", "codex/gpt-6.3-astra");
    assert.deepEqual(result, {
      active: 2,
      available: true,
      reason:
        "Host load count complete across 2 page(s). Provider codex and model gpt-6.3-astra are available in the selected workspace.",
    });
    assert.equal(calls.agentList.length, 2);
    assert.equal(calls.agentList[0].scope, "active");
    assert.equal(calls.agentList[0].filter.includeBackground, true);
    assert.equal(calls.agentList[0].filter.workspaceId, undefined);
    assert.equal(calls.agentList[1].page.cursor, "page-2");
    assert.deepEqual(calls.listModels[0], {
      provider: "codex",
      options: { cwd: "/workspace/repo" },
    });
    assert.deepEqual(calls.workspaceRefresh, ["ws-selected"]);
  }

  {
    const { api, calls } = mockApi({
      pages: [
        {
          entries: [
            { agent: { status: "running", backgroundWork: { count: 0 } } },
          ],
          pageInfo: { hasMore: true, nextCursor: null, prevCursor: null },
        },
      ],
    });
    const result = await mod.probe(api, "ws-selected", "codex/gpt-6.3-astra");
    assert.equal(result.active, null);
    assert.equal(result.available, true);
    assert.match(result.reason, /incomplete cursor/u);
  }

  {
    const { api, calls } = mockApi({
      providers: [
        { provider: "codex", available: false, error: "login required" },
      ],
    });
    const result = await mod.probe(api, "ws-selected", "codex/gpt-6.3-astra");
    assert.equal(result.active, 0);
    assert.equal(result.available, false);
    assert.match(result.reason, /login required/u);
    assert.equal(calls.listModels.length, 0);
  }

  {
    const { api } = mockApi({
      models: [{ id: "gpt-6.2", isSelectable: true }],
    });
    const result = await mod.probe(api, "ws-selected", "codex/gpt-6.3-astra");
    assert.equal(result.available, false);
    assert.match(result.reason, /not available/u);
  }

  {
    const { api } = mockApi({ models: null });
    const result = await mod.probe(api, "ws-selected", "codex/gpt-6.3-astra");
    assert.equal(result.available, null);
    assert.match(result.reason, /model list is missing/u);
  }

  {
    const { api, calls } = mockApi({ workspace: null });
    const result = await mod.probe(api, "ws-selected", "codex/gpt-6.3-astra");
    assert.equal(result.active, 0);
    assert.equal(result.available, null);
    assert.match(result.reason, /no longer exists/u);
    assert.equal(calls.listModels.length, 0);
  }

  {
    const { api } = mockApi({
      listAvailableError: new Error("daemon offline"),
    });
    const result = await mod.probe(api, "ws-selected", "codex/gpt-6.3-astra");
    assert.equal(result.available, null);
    assert.match(result.reason, /daemon offline/u);
  }

  console.log("load tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
