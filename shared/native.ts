import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
export const field = "legion.launch";
export const ticket = z.object({
  id: z.string().min(10),
  mode: z.enum(["research", "relay", "pincer", "race", "cover"]),
});
export type Ticket = z.infer<typeof ticket>;
export const launchEvent = ticket.extend({ workspace: z.string(), agent: z.string() });
export type Launch = z.infer<typeof launchEvent>;
export const launches = defineSubscription({
  name: "legion.launch",
  input: z.object({ id: z.string().min(10) }),
  event: launchEvent,
});
