const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const source = fs.readFileSync("shared/isolation.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const loaded = { exports: {} };
new Function("module", "exports", compiled.outputText)(loaded, loaded.exports);
const { createLegionWorktree, runAcceptanceCommand } = loaded.exports;

function worktreeApi(options = {}) {
  const createdRequests = [];
  const source = options.source ?? {
    id: "source",
    workspaceDirectory: "C:\\repo",
    branch: "main",
    baseBranch: "main",
  };
  const target = options.target ?? {
    id: "target",
    workspaceDirectory: "C:\\worktrees\\legion",
    branch: "legion/task",
  };
  const api = {
    workspaces: {
      ref: (id) => ({
        refresh: async () => (id === source.id ? source : null),
      }),
      create: async (request) => {
        createdRequests.push(request);
        return {
          id: target.id,
          directory: target.workspaceDirectory,
          refresh: async () => target,
        };
      },
    },
  };
  return { api, createdRequests };
}

function fakeWorkspace({
  onWrite,
  output = () => [],
  captureDelayMs = 0,
  onCreate,
  captureError,
} = {}) {
  let writeText = "";
  let killed = false;
  let createdOptions;
  const terminal = {
    write: (text) => {
      writeText += text;
      onWrite?.(text);
      return text.length;
    },
    capture: async () => {
      if (captureDelayMs)
        await new Promise((resolve) => setTimeout(resolve, captureDelayMs));
      if (captureError) throw captureError;
      return {
        lines: output(writeText, killed),
        totalLines: 1,
        requestId: "capture",
      };
    },
    kill: async () => {
      killed = true;
    },
  };
  return {
    workspace: {
      directory: "C:\\worktrees\\legion",
      terminals: {
        create: async (options) => {
          createdOptions = options;
          onCreate?.(terminal);
          return terminal;
        },
      },
    },
    terminal,
    get writeText() {
      return writeText;
    },
    get killed() {
      return killed;
    },
    get createdOptions() {
      return createdOptions;
    },
  };
}

async function main() {
  const fixture = worktreeApi();
  const result = await createLegionWorktree(fixture.api, "source", {
    title: "Legion task",
    branchName: "legion/task",
    operationKey: "campaign-17",
  });
  assert.deepEqual(result, {
    id: "target",
    cwd: "C:\\worktrees\\legion",
    branch: "legion/task",
  });
  assert.equal(fixture.createdRequests[0].source.cwd, "C:\\repo");
  assert.equal(fixture.createdRequests[0].source.baseBranch, "main");
  assert.equal(fixture.createdRequests[0].source.branchName, "legion/task");
  assert.equal(
    fixture.createdRequests[0].idempotencyKey,
    "legion:campaign-17:worktree:legion/task"
  );

  const same = worktreeApi({
    target: { id: "source", workspaceDirectory: "c:/repo/", branch: "main" },
  });
  await assert.rejects(
    createLegionWorktree(same.api, "source", {
      title: "Legion task",
      branchName: "legion/task",
      operationKey: "campaign-17",
    }),
    /instead of an isolated worktree/
  );

  const wrongBranch = worktreeApi({
    target: {
      id: "target",
      workspaceDirectory: "C:\\worktrees\\legion",
      branch: "other",
    },
  });
  await assert.rejects(
    createLegionWorktree(wrongBranch.api, "source", {
      title: "Legion task",
      branchName: "legion/task",
      operationKey: "campaign-17",
    }),
    /created branch other instead of legion.task/
  );
  const posix = fakeWorkspace({
    onWrite: (script) => {
      const marker = script.match(/(__LEGION_EXIT_[a-z0-9_]+_)/i)[1];
      posixOutput = ["all checks passed", marker + "0__"];
    },
    output: () => posixOutput,
  });
  let posixOutput = [];
  const passed = await runAcceptanceCommand(
    posix.workspace,
    "echo 'safe'; test 1 -eq 1",
    {
      shell: "posix",
      pollIntervalMs: 50,
    }
  );
  assert.equal(passed.passed, true);
  assert.equal(passed.exitCode, 0);
  assert.equal(posix.createdOptions.cwd, "C:\\worktrees\\legion");
  assert.match(posix.writeText, /eval 'echo '\\''safe'\\''; test 1 -eq 1'/);

  let powershellOutput = [];
  const powershell = fakeWorkspace({
    onWrite: (script) => {
      const marker = script.match(/(__LEGION_EXIT_[a-z0-9_]+_)/i)[1];
      powershellOutput = [marker + "7__"];
    },
    output: () => powershellOutput,
  });
  const failed = await runAcceptanceCommand(
    powershell.workspace,
    "Write-Error 'expected'",
    {
      shell: "powershell",
      pollIntervalMs: 50,
    }
  );
  assert.equal(failed.passed, false);
  assert.equal(failed.exitCode, 7);
  assert.equal(powershell.writeText.endsWith("\r"), true);
  assert.equal(powershell.killed, true);
  assert.match(
    powershell.writeText,
    /Write-Output \('.*' \+ \[string\]\$__legion_code/
  );

  let shortMarkerOutput = [];
  let captureCount = 0;
  const shortCapture = fakeWorkspace({
    onWrite: (script) => {
      const marker = script.match(/(__LEGION_EXIT_[a-z0-9_]+_)/i)[1];
      shortMarkerOutput = [marker + "0__"];
    },
    output: () =>
      ++captureCount === 1
        ? ["prior diagnostic " + "x".repeat(80)]
        : shortMarkerOutput,
  });
  const shortResult = await runAcceptanceCommand(
    shortCapture.workspace,
    "echo done",
    {
      shell: "posix",
      pollIntervalMs: 50,
    }
  );
  assert.equal(shortResult.passed, true);
  assert.match(shortResult.output, /prior diagnostic/);
  assert.match(shortResult.output, /__LEGION_EXIT_.*0__/);
  const timed = fakeWorkspace();
  const timedOut = await runAcceptanceCommand(
    timed.workspace,
    "wait-for-ever",
    {
      shell: "posix",
      timeoutMs: 1,
      pollIntervalMs: 50,
    }
  );
  assert.equal(timedOut.timedOut, true);
  assert.equal(timed.killed, true);

  const abortController = new AbortController();
  const cancel = fakeWorkspace();
  const running = runAcceptanceCommand(cancel.workspace, "wait-for-ever", {
    shell: "posix",
    timeoutMs: 2_000,
    pollIntervalMs: 50,
    signal: abortController.signal,
  });
  setTimeout(() => abortController.abort(), 5);
  const aborted = await running;
  assert.equal(aborted.aborted, true);
  assert.equal(cancel.killed, true);

  const beforeWriteController = new AbortController();
  const abortedBeforeWrite = fakeWorkspace({
    onCreate: () => beforeWriteController.abort(),
  });
  const noStart = await runAcceptanceCommand(
    abortedBeforeWrite.workspace,
    "must not run",
    {
      shell: "posix",
      signal: beforeWriteController.signal,
    }
  );
  assert.equal(noStart.aborted, true);
  assert.equal(abortedBeforeWrite.writeText, "");
  assert.equal(abortedBeforeWrite.killed, true);

  const captureFailure = fakeWorkspace({
    captureError: new Error("capture failed"),
  });
  await assert.rejects(
    runAcceptanceCommand(captureFailure.workspace, "echo test", {
      shell: "posix",
    }),
    /capture failed/
  );
  assert.equal(captureFailure.killed, true);

  console.log(
    "PASS worktree isolation, stable idempotency, shell exit markers, timeout and abort"
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
