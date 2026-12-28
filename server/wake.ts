import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// 0.21/0.22 pass the process-wide API to handlers only. Request an empty
// listing over the daemon's own loopback listener. No campaign data travels.
export function wake(root: string) {
  const { listen, serverId } = JSON.parse(readFileSync(join(root, "..", "paseo.pid"), "utf8"));
  const port =
    typeof listen === "string" &&
    listen.match(/^(?:127\.0\.0\.1|localhost|0\.0\.0\.0):(\d+)$/)?.[1];
  if (!port || !serverId || typeof WebSocket === "undefined") return;
  const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws");
  const timeout = setTimeout(() => ws.close(), 5000);
  ws.onclose = () => clearTimeout(timeout);
  ws.onerror = () => clearTimeout(timeout);
  ws.onopen = () =>
    ws.send(
      JSON.stringify({
        type: "hello",
        clientId: randomUUID(),
        clientType: "cli",
        protocolVersion: 1,
        capabilities: {},
      }),
    );
  ws.onmessage = (e) => {
    if (typeof e.data !== "string") return;
    try {
      const msg = JSON.parse(e.data);
      if (
        msg.type === "session" &&
        msg.message?.type === "status" &&
        msg.message.payload?.serverId === serverId
      ) {
        ws.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "plugin.rpc.invoke.request",
              requestId: randomUUID(),
              pluginId: "legion",
              method: "legion.list",
              input: { workspace: "" },
            },
          }),
        );
      }
      if (msg.message?.type === "plugin.rpc.invoke.response") ws.close();
    } catch {
      ws.close();
    }
  };
}
