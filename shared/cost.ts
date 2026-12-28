import { z } from "zod";

/** Prices are USD per million tokens. A missing model price means unknown cost. */
export const pricingSchema = z.record(
  z.string(),
  z.object({
    input: z.number().finite().nonnegative(),
    output: z.number().finite().nonnegative(),
    cachedInput: z.number().finite().nonnegative(),
  }),
);
export type Pricing = z.infer<typeof pricingSchema>;

/** Optional per-session accounting fields for persisted Legion snapshots. */
export const sessionCostSchema = z.object({
  actualCostUsd: z.number().finite().nonnegative().optional(),
  estimatedCostUsd: z.number().finite().nonnegative().optional(),
  estimatedTokens: z.number().int().nonnegative().optional(),
  estimatedTurnIds: z.array(z.string()).optional(),
});

export const usageSchema = z.object({
  inputTokens: z.number().finite().nonnegative().optional(),
  cachedInputTokens: z.number().finite().nonnegative().optional(),
  outputTokens: z.number().finite().nonnegative().optional(),
  totalCostUsd: z.number().finite().nonnegative().optional(),
});
export type UsageSnapshot = z.infer<typeof usageSchema>;

function getPrice(model: string, pricing: Pricing) {
  const normalized = model.trim().toLowerCase();
  const exact = Object.entries(pricing).find(([key]) => key.toLowerCase() === normalized)?.[1];
  if (exact) return exact;
  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return undefined;
  const name = normalized.slice(slash + 1);
  return Object.entries(pricing).find(([key]) => key.toLowerCase() === name)?.[1];
}

/** Estimate one latest-turn usage snapshot. Cached tokens are part of input tokens. */
export function estimateTurnCostUsd(
  usage: UsageSnapshot | null | undefined,
  model: string,
  pricing: Pricing,
): { costUsd: number; tokens: number } | null {
  if (!usage) return null;
  const price = getPrice(model, pricing);
  if (!price || (usage.inputTokens === undefined && usage.outputTokens === undefined)) return null;
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(input, usage.cachedInputTokens ?? 0);
  const output = usage.outputTokens ?? 0;
  return {
    costUsd:
      ((input - cached) * price.input + cached * price.cachedInput + output * price.output) /
      1_000_000,
    tokens: input + output,
  };
}
