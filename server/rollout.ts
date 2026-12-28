import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { State } from "../shared/campaign";

// Only inspect the tail of this exact Codex thread. Never store message contents.
export async function totals(id: string, created: number) {
  if (!/^[0-9a-f-]{36}$/i.test(id) || !Number.isFinite(created)) return;
  const home = join(homedir(), ".codex-paseo");
  for (const dir of [
    ...new Set(
      [0, -1, 1].map((n) =>
        join(
          home,
          "sessions",
          ...new Date(created + n * 86400000).toISOString().slice(0, 10).split("-"),
        ),
      ),
    ),
    join(home, "archived_sessions"),
  ]) {
    const file = (await readdir(dir).catch(() => [])).find(
      (f) => f.startsWith("rollout-") && f.endsWith("-" + id + ".jsonl"),
    );
    if (!file) continue;
    const h = await open(join(dir, file), "r");
    try {
      const size = (await h.stat()).size,
        len = Math.min(size, 512 * 1024),
        buf = Buffer.alloc(len);
      await h.read(buf, 0, len, size - len);
      for (const line of buf.toString().split("\n").reverse()) {
        if (!line.includes('"token_count"')) continue;
        try {
          const event = JSON.parse(line);
          if (event.type !== "event_msg" || event.payload.type !== "token_count") continue;
          const u = event.payload.info?.total_token_usage;
          if (!u) continue;
          const { input_tokens: i, output_tokens: o, cached_input_tokens: c = 0 } = u;
          if ([i, o, c].every((v) => Number.isSafeInteger(v) && v >= 0) && c <= i)
            return { i, o, c };
        } catch {}
      }
    } finally {
      await h.close();
    }
  }
}
export function localMeter() {
  const last = new Map<string, number>();
  return async (s: State, api: PaseoApi, save: () => void, force = false) => {
    await Promise.all(
      s.sessions.map(async (t) => {
        if (
          t.actualCostUsd !== undefined ||
          t.server ||
          !t.agent ||
          t.key.startsWith("retired-") ||
          (!force && Date.now() - (last.get(t.agent) ?? 0) < 12000)
        )
          return;
        last.set(t.agent, Date.now());
        try {
          const a = (await api.agents.ref(t.agent).refresh())?.agent;
          if (
            !a ||
            a.provider !== "codex" ||
            !a.persistence?.sessionId ||
            !a.model ||
            a.lastUsage?.totalCostUsd != null
          )
            return;
          const price = s.pricing["codex/" + a.model] ?? s.pricing[a.model];
          if (!price) return;
          const created = new Date(a.createdAt).getTime();
          if (created < s.started - 60000) return;
          const u = await totals(a.persistence.sessionId, created);
          if (!u) return;
          const usd =
            ((u.i - u.c) * price.input + u.c * price.cachedInput + u.o * price.output) / 1e6;
          if (t.cost == null || usd > t.cost) {
            t.cost = usd;
            t.rolloutCostUsd = usd;
            save();
          }
        } catch {
          /* Unavailable rollouts leave the SDK estimate intact. */
        }
      }),
    );
  };
}
