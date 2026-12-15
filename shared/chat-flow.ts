import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const chain = z
  .object({
    root: id,
    active: id,
    members: z.array(id).min(2).max(64),
  })
  .strict();

export type ChatChain = z.infer<typeof chain>;

// Only resolve IDs already visible to this client. No account or prompt fields.
export const chatChains = defineRpc({
  name: "daemon-link.chats.continuations",
  input: z.object({ ids: z.array(id).min(2).max(4096) }).strict(),
  output: z.object({ chains: z.array(chain) }).strict(),
});

// Separate from history.route so older clients never open their recovery screen automatically.
export const chatOpening = defineRpc({
  name: "daemon-link.chats.opening",
  input: z.object({ agentId: id, workspaceId: z.string().min(1).max(512) }).strict(),
  output: z.object({ mode: z.enum(["native", "progressive"]) }).strict(),
});
