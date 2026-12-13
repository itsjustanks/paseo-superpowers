import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { compareImageRpc } from "./visual-compare";

export const completionSettings = defineSettings({
  id: "completion", scope: "host", version: 1,
  schema: z.object({
    reports: z.enum(["work", "visual", "off"]).default("work"),
    guidance: z.boolean().default(true),
    ciFollowThrough: z.boolean().default(false),
  }),
});

export const completionKind = "work-recap";
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().nonnegative();
export const completionSchema = z.object({
  outcome: z.enum(["completed", "canceled", "failed"]),
  summary: z.string().max(360),
  edits: count,
  checks: z.object({ passed: count, failed: count, unknown: count }),
  toolFailures: count,
  openTasks: count,
  workers: z.object({ active: count, finished: count, failed: count, canceled: count }),
  background: count.nullable(),
  incomplete: z.boolean(),
  visual: z.boolean(),
  contextPercent: z.number().nonnegative().optional(),
  captures: z.array(z.object({ id: hash, label: z.string().max(90), aspectRatio: z.number().positive() })).max(4),
  unavailable: count,
  watching: z.boolean(),
}).strict();
export type Completion = z.infer<typeof completionSchema>;
export const completionCapture = defineRpc({
  name: "daemon-link.completion.capture",
  input: z.object({ agentId: compareImageRpc.input.shape.agentId, id: hash }).strict(),
  output: compareImageRpc.output,
});
