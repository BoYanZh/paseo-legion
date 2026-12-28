import type { PaseoApi, PaseoProviderUsageResult } from "@getpaseo/client";
import type { State } from "../shared/campaign";
export function evaluate(s: State, r?: PaseoProviderUsageResult, now = Date.now()) {
  const providers = r?.providers.filter(
    (p) => p.providerId === "codex" && p.status === "available",
  );
  const stale =
    !r || !Number.isFinite(Date.parse(r.fetchedAt)) || now - Date.parse(r.fetchedAt) > 600000;
  const notes: string[] = [],
    blocks: string[] = [];
  for (const [name, duration, min] of [
    ["5h", 18000, s.reserve5],
    ["Weekly", 604800, s.reserveWeek],
  ] as const) {
    if (!min.trim() || !(Number(min) >= 0 && Number(min) <= 100))
      throw Error("额度保留比例应为 0 到 100");
    if (!Number(min)) continue;
    const w = providers
      ?.flatMap((p) => p.windows)
      .filter(
        (w) =>
          (w.durationSeconds === duration || w.id.toLowerCase() === name.toLowerCase()) &&
          (!w.resetsAt || Date.parse(w.resetsAt) > now) &&
          typeof w.remainingPct === "number",
      )
      .sort((a, b) => Number(a.remainingPct) - Number(b.remainingPct))[0];
    const expired = !!w?.resetsAt && Date.parse(w.resetsAt) <= now;
    const v = expired ? null : w?.remainingPct;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100) {
      notes.push(name + " 未知");
      if (s.strictQuota) blocks.push(name + " 未知");
      continue;
    }
    notes.push(name + " " + v + "%" + (stale ? "（旧数据）" : ""));
    if (v <= Number(min)) blocks.push(name + " 剩余 " + v + "% ≤ " + min + "%");
    else if (stale && s.strictQuota) blocks.push(name + " 数据超过 10 分钟");
  }
  return { summary: notes.join(" · "), reason: blocks.join("，") };
}
export function guard() {
  const cache = new Map<
    string,
    { at: number; request: Promise<PaseoProviderUsageResult | undefined> }
  >();
  return async (s: State, key: string, model: string, api: PaseoApi, save: () => void) => {
    if (!/^codex(\/|$)/.test(model) || (s.reserve5 === "0" && s.reserveWeek === "0")) return;
    let item = cache.get(key);
    if (!item || Date.now() - item.at >= 30000) {
      let timer: ReturnType<typeof setTimeout>;
      const request = Promise.race([
        api.providers.listUsage().catch(() => undefined),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 8000);
        }),
      ]).finally(() => clearTimeout(timer));
      item = { at: Date.now(), request };
      cache.set(key, item);
    }
    const { summary, reason } = evaluate(s, await item.request);
    const label = key || "本机";
    if (s.quota[label] !== summary) {
      s.quota[label] = summary;
      save();
    }
    if (reason && !s.hold) {
      s.hold = "paused";
      s.notice =
        "Codex 额度保护 · " + label + " · " + reason + "。调整保留比例或等待额度恢复后继续。";
      save();
    }
  };
}
