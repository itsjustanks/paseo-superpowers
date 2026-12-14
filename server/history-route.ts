import type { PluginServerContext } from "@getpaseo/plugin/server";
import { historyRoute } from "../shared/history-route";
import { historyPageSize, historyWindow, type HistorySource, type TimelinePage } from "../shared/history-window";

type Probe = TimelinePage<{ turnId?: string | null; seqStart: number }> & {
  agent?: { id: string; workspaceId?: string | null; archivedAt?: unknown; background?: boolean } | null;
};

// Measure turn span, not total chat length. Sequence numbers count streamed
// changes too, so this is a conservative routing hint, not a byte estimate.
const longSpan = 4096;
export async function needsPaging(source: HistorySource<Probe>, agentId: string, workspaceId: string) {
  function owns(page: Probe) {
    const a = page.agent;
    return a?.id === agentId && a.workspaceId === workspaceId && !a.archivedAt && !a.background;
  }
  const head = await historyWindow(source, agentId, { direction: "tail" }, 1);
  if (!owns(head) || !head.endCursor || head.endCursor.seq <= longSpan) return false;
  const tail = await historyWindow(source, agentId, { direction: "tail" });
  if (!owns(tail) || !tail.startCursor || tail.epoch !== head.epoch) return false;
  if (tail.entries.length < historyPageSize && tail.hasOlder) return true;
  // Look behind the oldest turn the stock 40-row page would expand.
  const oldest = tail.entries.find((row) => row.turnId);
  if (!oldest) return false;
  if (oldest.seqStart <= longSpan || !tail.hasOlder) return false;
  const sample = await historyWindow(
    source,
    agentId,
    {
      direction: "before",
      cursor: {
        epoch: tail.startCursor.epoch,
        seq: oldest.seqStart - longSpan,
      },
    },
    1,
  );
  return owns(sample) && sample.entries[0]?.turnId === oldest.turnId;
}

export function registerHistoryRoute(server: PluginServerContext) {
  server.handle(historyRoute, async ({ agentId, workspaceId }, { paseo }) => {
    try {
      return { paged: await needsPaging(paseo.agents.ref(agentId).timeline, agentId, workspaceId) };
    } catch (err) {
      return { paged: err instanceof Error && err.message === "Logical message too large" };
    }
  });
}
