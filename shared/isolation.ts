import type { PaseoApi as PluginPaseoApi } from "@getpaseo/client";
import type { PaseoWorkspaceHandle } from "@getpaseo/client";

export interface LegionWorktree {
  id: string;
  cwd: string;
  branch: string;
}

export interface CreateLegionWorktreeInput {
  title: string;
  branchName: string;
  operationKey: string;
}

type WorkspaceApi = Pick<PluginPaseoApi, "workspaces">;

/** Creates or recovers one operation-owned worktree from a source workspace. */
export async function createLegionWorktree(
  api: WorkspaceApi,
  sourceWorkspaceId: string,
  input: CreateLegionWorktreeInput
): Promise<LegionWorktree> {
  const title = input.title.trim();
  const branchName = input.branchName.trim();
  const operationKey = input.operationKey.trim();
  if (!sourceWorkspaceId.trim())
    throw new Error("sourceWorkspaceId is required");
  if (!title) throw new Error("worktree title is required");
  if (!branchName) throw new Error("worktree branchName is required");
  if (!operationKey) throw new Error("operationKey is required");

  const source = await api.workspaces.ref(sourceWorkspaceId).refresh();
  const sourceCwd = source?.workspaceDirectory?.trim();
  if (!source || !sourceCwd)
    throw new Error(
      "Source workspace " + sourceWorkspaceId + " has no directory"
    );

  const created = await api.workspaces.create({
    title,
    idempotencyKey: "legion:" + operationKey + ":worktree:" + branchName,
    source: {
      kind: "worktree",
      cwd: sourceCwd,
      action: "branch-off",
      branchName,
      ...(source.branch ?? source.baseBranch
        ? { baseBranch: source.branch ?? source.baseBranch ?? undefined }
        : {}),
    },
  });
  const snapshot = await created.refresh();
  const cwd = snapshot?.workspaceDirectory?.trim();
  const branch = snapshot?.branch?.trim();
  if (!snapshot || !cwd)
    throw new Error(
      "Paseo created worktree " + created.id + " without a directory snapshot"
    );
  if (created.id === sourceWorkspaceId || samePath(cwd, sourceCwd)) {
    throw new Error(
      "Paseo returned the source workspace instead of an isolated worktree"
    );
  }
  if (!branch || branch !== branchName) {
    throw new Error(
      "Paseo created branch " +
        (branch ?? "(none)") +
        " instead of " +
        branchName
    );
  }
  return { id: created.id, cwd, branch };
}

export interface AcceptanceCommandOptions {
  /** The remote daemon's interactive shell. The plugin SDK does not expose host OS. */
  shell: "powershell" | "posix";
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

export interface AcceptanceCommandResult {
  passed: boolean;
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  aborted: boolean;
}

type AcceptanceWorkspace = Pick<
  PaseoWorkspaceHandle,
  "directory" | "terminals"
>;

/** Runs an acceptance command in the workspace terminal and reads its exit marker. */
export async function runAcceptanceCommand(
  workspace: AcceptanceWorkspace,
  command: string,
  options: AcceptanceCommandOptions
): Promise<AcceptanceCommandResult> {
  const source = command.trim();
  if (!source) throw new Error("acceptance command is required");
  if (!options?.shell) throw new Error("acceptance shell is required");
  const timeoutMs = bounded(options.timeoutMs ?? 10 * 60_000, 1, 60 * 60_000);
  const pollIntervalMs = bounded(options.pollIntervalMs ?? 500, 50, 5_000);
  const cwd = workspace.directory?.trim();
  if (!cwd) throw new Error("Acceptance workspace has no directory");
  if (options.signal?.aborted) {
    return {
      passed: false,
      exitCode: null,
      output: "",
      timedOut: false,
      aborted: true,
    };
  }

  const marker = "__LEGION_EXIT_" + randomToken() + "_";
  const terminal = await workspace.terminals.create({
    cwd,
    name: "legion-acceptance",
  });
  try {
    if (options.signal?.aborted) {
      return {
        passed: false,
        exitCode: null,
        output: "",
        timedOut: false,
        aborted: true,
      };
    }
    const script =
      options.shell === "powershell"
        ? powershellScript(source, marker)
        : posixScript(source, marker);
    terminal.write(script + "\r");

    const deadline = Date.now() + timeoutMs;
    let output = "";
    while (true) {
      if (options.signal?.aborted) {
        output = await captureText(terminal, output, marker);
        return {
          passed: false,
          exitCode: null,
          output,
          timedOut: false,
          aborted: true,
        };
      }

      output = await captureText(terminal, output, marker);
      const exitCode = readExitCode(output, marker);
      if (exitCode !== null) {
        return {
          passed: exitCode === 0,
          exitCode,
          output,
          timedOut: false,
          aborted: false,
        };
      }
      if (Date.now() >= deadline) {
        output = await captureText(terminal, output, marker);
        return {
          passed: false,
          exitCode: null,
          output,
          timedOut: true,
          aborted: false,
        };
      }
      await waitForPoll(
        Math.min(pollIntervalMs, deadline - Date.now()),
        options.signal
      );
    }
  } finally {
    await stopTerminal(terminal);
  }
}

function posixScript(command: string, marker: string): string {
  return (
    "eval " +
    quotePosix(command) +
    "; __legion_code=$?; printf '\\n" +
    marker +
    '%s__\\n\' "$__legion_code"'
  );
}

function powershellScript(command: string, marker: string): string {
  const quoted = "'" + command.replace(/'/g, "''") + "'";
  return [
    "$global:LASTEXITCODE = $null",
    "try { Invoke-Expression " +
      quoted +
      "; $__legion_ok = $?; $__legion_external = $global:LASTEXITCODE; if ($null -ne $__legion_external) { $__legion_code = [int]$__legion_external } elseif ($__legion_ok) { $__legion_code = 0 } else { $__legion_code = 1 } } catch { $__legion_code = 1; Write-Error $_ }",
    "Write-Output ('" + marker + "' + [string]$__legion_code + '__')",
    "",
  ].join("; ");
}

function quotePosix(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function readExitCode(output: string, marker: string): number | null {
  const matches = [...output.matchAll(new RegExp(marker + "(\\d+)__", "g"))];
  if (!matches.length) return null;
  const code = Number(matches[matches.length - 1][1]);
  return Number.isSafeInteger(code) ? code : null;
}

async function captureText(
  terminal: Awaited<ReturnType<AcceptanceWorkspace["terminals"]["create"]>>,
  previous: string,
  marker: string
): Promise<string> {
  const capture = await terminal.capture({ stripAnsi: true });
  const text = capture.lines.join("\n");
  if (text.includes(marker) && text.length < previous.length)
    return previous + "\n" + text;
  return text.length >= previous.length ? text : previous;
}

async function stopTerminal(
  terminal: Awaited<ReturnType<AcceptanceWorkspace["terminals"]["create"]>>
): Promise<void> {
  try {
    await terminal.kill();
  } catch {
    // The process may have exited while cancellation or timeout was handled.
  }
}

function waitForPoll(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

function bounded(value: number, min: number, max: number): number {
  return Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.trunc(value)))
    : min;
}

function randomToken(): string {
  return (
    Date.now().toString(36) +
    "_" +
    Math.random().toString(36).slice(2) +
    "_" +
    Math.random().toString(36).slice(2)
  );
}

function samePath(a: string, b: string): boolean {
  const normalize = (value: string) =>
    value.replace(/[\\/]+/g, "/").replace(/\/$/, "");
  const left = normalize(a);
  const right = normalize(b);
  return /^[a-z]:/i.test(left) || /^[a-z]:/i.test(right)
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}
