import { useLayoutEffect, useRef } from "react";
import { useNewWorkspace, type PluginClientContext } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";

// Only this slot receives the current project and worktree settings.
export type SetupBridge = { open?: () => Promise<void> };
export function Launcher({ client, bridge }: { client: PluginClientContext; bridge: SetupBridge }) {
  const setup = useNewWorkspace(),
    toast = useToast();
  const pending = useRef(false);
  const attempt = useRef<{ choice: string; key: string; id?: string } | null>(null);
  async function launch() {
    const { project, isolation, baseRef, branch, metadata } = setup;
    if (!project) throw Error("请先选择项目");
    if (pending.current) return;
    pending.current = true;
    try {
      const choice = JSON.stringify([
        setup.host.id,
        project.id,
        isolation,
        baseRef,
        branch,
        metadata,
      ]);
      if (attempt.current?.choice !== choice)
        attempt.current = {
          choice,
          key: "legion-launch-" + Date.now() + "-" + Math.random().toString(36).slice(2),
        };
      const entry = attempt.current;
      if (!entry.id) {
        const { projects } = await client.paseo.projects.list();
        const selected = projects.find((p) => p.projectId === project.id);
        if (!selected?.projectRootPath) throw Error("找不到所选项目，请重新选择项目");
        const path = selected.projectRootPath;
        const source =
          isolation === "local"
            ? { kind: "directory" as const, path, projectId: project.id }
            : baseRef?.type === "change-request"
              ? {
                  kind: "worktree" as const,
                  cwd: path,
                  projectId: project.id,
                  action: "checkout" as const,
                  checkoutSource: { kind: "change_request" as const, number: baseRef.number },
                }
              : {
                  kind: "worktree" as const,
                  cwd: path,
                  projectId: project.id,
                  action: "branch-off" as const,
                  ...(baseRef ? { baseBranch: baseRef.name } : {}),
                  ...(branch ? { branchName: branch } : {}),
                };
        const workspace = await client.paseo.workspaces.create({
          title: "Legion · " + project.name,
          source,
          idempotencyKey: entry.key,
          ...(Object.keys(metadata).length ? { metadata } : {}),
        });
        entry.id = workspace.id;
      }
      // New workspace items have no navigation prop. This host API both opens and focuses the panel.
      for (let i = 0; ; i++) {
        try {
          client.openPanel("legion", { workspaceId: entry.id, location: "workspace" });
          break;
        } catch (e) {
          if (i >= 12 || !String(e).includes("context is unavailable")) throw e;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
      attempt.current = null;
    } catch (e) {
      toast.error(String(e));
    } finally {
      pending.current = false;
    }
  }
  useLayoutEffect(() => {
    bridge.open = launch;
    return () => {
      if (bridge.open === launch) delete bridge.open;
    };
  });
  return null;
}
