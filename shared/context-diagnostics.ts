import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const tokens = z.number().int().nonnegative();
const evidence = z.object({
  compaction: z.object({
    timestamp: z.string().nullable(),
    trigger: z.enum(["auto", "manual"]).nullable(),
    preTokens: tokens.nullable(),
  }).nullable(),
  completedSkillCalls: z.number().int().positive().nullable(),
});

export const contextDiagnostics = defineRpc({
  name: "daemon-link.agent-controls.context",
  input: z.object({ agentId: z.string().trim().min(1).max(200) }),
  output: z.object({
    reading: z.object({
      provider: z.string(),
      model: z.string().nullable(),
      used: tokens.nullable(),
      maximum: tokens.nullable(),
      percent: z.number().nullable(),
      change: z.number().int().nullable(),
      cachedInput: tokens.nullable(),
      evidence: evidence.nullable(),
      instructions: z.object({ characters: tokens, repeated: tokens }).optional(),
      skills: z.object({ locations: tokens, extra: tokens, partial: z.boolean() }).optional(),
    }).nullable(),
    warning: z.object({ id: z.string(), threshold: z.number() }).nullable(),
  }),
});

export type ContextDiagnostics = z.infer<typeof contextDiagnostics.output>;
export type ContextEvidence = z.infer<typeof evidence>;

export const CONTEXT_HANDOFF = [
  "Goal and current status:",
  "Decisions and constraints:",
  "Files or references:",
  "Checks completed and results:",
  "Next step and open questions:",
].join("\n\n");
