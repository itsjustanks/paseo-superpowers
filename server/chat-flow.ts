import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { chatChains, chatOpening, type ChatChain } from "../shared/chat-flow";
import {
  chatWindow,
  historyPageSize,
  type HistorySource,
  type TimelinePage,
} from "../shared/history-window";
import { paseoHome } from "./memories/env";

// ZeroSub's continued-from label records creation, not the active writer after
// switching back. Only its committed chain can identify the current account tab.
export function visibleChains(state: unknown, visible: Set<string>): ChatChain[] {
  const records = (state as { continuations?: Record<string, unknown> } | null)?.continuations;
  if (!records || typeof records !== "object" || Array.isArray(records)) return [];
  const candidates: ChatChain[] = [];
  const seen = new Set<string>(),
    conflicts = new Set<string>();
  for (const [root, value] of Object.entries(records)) {
    const record = value as { activeAgentId?: unknown; members?: Record<string, unknown>; pending?: unknown };
    if (!record?.members || typeof record.members !== "object" || Array.isArray(record.members)) continue;
    const members = Object.keys(record.members);
    for (const id of members) {
      if (seen.has(id)) conflicts.add(id);
      seen.add(id);
    }
    const active = record.activeAgentId;
    if (
      record.pending ||
      typeof active !== "string" ||
      !members.includes(root) ||
      !members.includes(active) ||
      members.length < 2 ||
      members.length > 64 ||
      !members.every((id) => visible.has(id))
    )
      continue;
    const accounts = members.map((id) => (record.members![id] as { accountId?: unknown } | null)?.accountId);
    if (!accounts.every((v) => typeof v === "string" && v.startsWith("codex-")) || new Set(accounts).size < 2)
      continue;
    candidates.push({ root, active, members });
  }
  return candidates.filter((c) => !c.members.some((id) => conflicts.has(id)));
}

export async function readChains(ids: string[], home = paseoHome()) {
  try {
    const state = await open(
      join(home, "zerosub", "state.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await state.stat();
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return [];
      const bytes = Buffer.alloc(stat.size);
      if ((await state.read(bytes, 0, bytes.length, 0)).bytesRead !== stat.size) return [];
      return visibleChains(JSON.parse(bytes.toString("utf8")), new Set(ids));
    } finally {
      await state.close();
    }
  } catch {
    // Optional integration. Never hide a real chat when the source is unavailable.
    return [];
  }
}

type Probe = TimelinePage<{
  item: { type: string };
  turnId?: string | null;
  seqStart: number;
  seqEnd: number;
}> & {
  agent?: {
    id: string;
    workspaceId?: string | null;
    archivedAt?: unknown;
    hidden?: boolean;
    internal?: boolean;
    background?: boolean;
  } | null;
};

// Never fetch a whole turn to find out how big it is. Look at the actual
// boundary of Paseo's first 40 rows, not sequence distance (token deltas).
export async function openingMode(
  source: HistorySource<Probe>,
  agentId: string,
  workspaceId: string,
): Promise<"native" | "progressive"> {
  const valid = ({ agent: a }: Probe) =>
    a?.id === agentId &&
    a.workspaceId === workspaceId &&
    !a.archivedAt &&
    !a.hidden &&
    !a.internal &&
    !a.background;
  try {
    const page = await chatWindow(source, agentId, { direction: "tail" });
    if (!valid(page)) return "native";
    if (page.entries.length > historyPageSize) return "progressive";
    const budget = 512 * 1024;
    const size = Buffer.byteLength(JSON.stringify(page.entries));
    if (size > budget) return "progressive";
    if (!page.hasOlder || !page.startCursor) return "native";
    if (page.entries.length < historyPageSize) return "progressive";
    const first = page.entries[0];
    if (!first.turnId && first.item.type === "user_message") return "native";
    const prior = await chatWindow(source, agentId, { direction: "before", cursor: page.startCursor });
    if (!valid(prior)) return "native";
    if (size + Buffer.byteLength(JSON.stringify(prior.entries)) > budget) return "progressive";
    if (!prior.hasOlder) return "native";
    // Paseo treats a steering message with the same turn ID as part of
    // that turn. Only compare adjacent rows. Plugin rows can have no ID.
    const boundary = [...prior.entries, first].some((row, i) => {
      const previous = prior.entries[i - 1];
      if (previous?.turnId && row.turnId) return previous.turnId !== row.turnId;
      return row.item.type === "user_message" && (i > 0 || !row.turnId);
    });
    return boundary ? "native" : "progressive";
  } catch (error) {
    return error instanceof Error && error.message === "Logical message too large" ? "progressive" : "native";
  }
}

export function registerChatFlow(server: PluginServerContext) {
  server.handle(chatChains, async ({ ids }) => ({ chains: await readChains(ids) }));
  server.handle(chatOpening, async ({ agentId, workspaceId }, { paseo }) => ({
    mode: await openingMode(paseo.agents.ref(agentId).timeline, agentId, workspaceId),
  }));
}
