import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { campaign } from "./campaign";
export const listing = defineRpc({
  name: "legion.list",
  input: z.object({ workspace: z.string() }),
  output: z.array(z.object({ id: z.string(), task: z.string() })),
});
export const sync = defineRpc({
  name: "legion.sync",
  input: z.object({
    id: z.string().regex(/^[a-z0-9-]{3,80}$/),
    workspace: z.string().min(1),
    revision: z.number().int(),
    state: campaign.optional(),
    action: z.enum(["sync", "stop", "member"]).default("sync"),
    key: z.enum(["a", "b", "scout", "lead", "reviewer"]).optional(),
    model: z.string().optional(),
  }),
  output: z.object({
    revision: z.number(),
    state: campaign.optional(),
    conflict: z.boolean(),
    busy: z.boolean(),
  }),
});
