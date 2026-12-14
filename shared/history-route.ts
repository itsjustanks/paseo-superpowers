import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Host-local. No account names, transcripts or cursors leave the host during discovery.
export const historyRoute = defineRpc({
  name: "daemon-link.history.route",
  input: z
    .object({ agentId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), workspaceId: z.string().min(1).max(512) })
    .strict(),
  output: z.object({ paged: z.boolean() }).strict(),
});
