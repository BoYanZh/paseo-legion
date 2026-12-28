const test = require("node:test"),
  assert = require("node:assert/strict");
require("./test-loader.cjs")();
const { estimateTurnCostUsd, pricingSchema, sessionCostSchema } = require("./shared/cost");
const { readCompletedTurn } = require("./shared/transport");
const rates = pricingSchema.parse({ "codex/gpt-x": { input: 8, cachedInput: 0.4, output: 40 } });
test("estimates cached and uncached tokens with explicit model rates", () => {
  assert.deepEqual(
    estimateTurnCostUsd(
      { inputTokens: 100000, cachedInputTokens: 60000, outputTokens: 2000 },
      "codex/gpt-x",
      rates,
    ),
    { costUsd: 0.424, tokens: 102000 },
  );
  assert.equal(estimateTurnCostUsd({ inputTokens: 1 }, "codex/unknown", rates), null);
});
test("session accounting fields are optional for old snapshots", () => {
  assert.deepEqual(sessionCostSchema.parse({}), {});
  assert.equal(sessionCostSchema.parse({ actualCostUsd: 0.12 }).actualCostUsd, 0.12);
});
test("readCompletedTurn includes only matching latest turn usage", async () => {
  const api = {
    agents: {
      ref: () => ({
        refresh: async () => ({
          agent: {
            status: "idle",
            lastUsage: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 4 },
          },
        }),
        timeline: {
          refetch: async () => ({
            entries: [
              { turnId: "t1", item: { type: "user_message", messageId: "m1" } },
              { turnId: "t1", item: { type: "assistant_message", messageId: "a1", text: "ok" } },
            ],
          }),
        },
      }),
    },
  };
  const r = await readCompletedTurn(api, "a", "m1");
  assert.equal(r.turnId, "t1");
  assert.deepEqual(r.usage, { inputTokens: 100, cachedInputTokens: 20, outputTokens: 4 });
});
