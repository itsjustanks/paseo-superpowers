// Bound the RPC itself. Slicing the result of a whole-turn read is too late:
// a single uninterrupted turn can exceed the daemon's message limit.
export const historyPageSize = 40;
export type Cursor = { epoch: string; seq: number };
export type HistoryRequest =
  | { direction: "tail"; cursor?: never }
  | { direction: "before" | "after"; cursor: Cursor };
export type HistoryOptions = HistoryRequest & { limit: number; wholeTurns: false; projection: "projected" };
export type TimelinePage<Entry> = {
  agentId: string;
  entries: readonly Entry[];
  startCursor?: Cursor | null;
  endCursor?: Cursor | null;
  hasNewer?: boolean;
  hasOlder?: boolean;
  epoch?: string;
  error?: unknown;
  reset?: boolean;
  gap?: boolean;
  staleCursor?: boolean;
};
export interface HistorySource<Page> {
  refetch(options: HistoryOptions): Promise<Page>;
}
export class HistoryChanged extends Error {
  constructor() {
    super("The history changed. Load the latest messages to continue.");
  }
}

export async function historyWindow<Page extends TimelinePage<unknown>>(
  source: HistorySource<Page>,
  id: string,
  request: HistoryRequest,
  size = historyPageSize,
  policy: "strict" | "chat" = "strict",
): Promise<Page> {
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("Invalid page size");
  let limit = Math.min(size, historyPageSize);
  for (;;) {
    try {
      const page = await source.refetch({ ...request, projection: "projected", wholeTurns: false, limit });
      if (page.error) throw new Error(String(page.error));
      if (
        page.agentId !== id ||
        page.gap ||
        page.reset ||
        page.staleCursor ||
        !Array.isArray(page.entries) ||
        (request.cursor && request.cursor.epoch !== page.epoch)
      )
        throw new HistoryChanged();
      const { startCursor: start, endCursor: end } = page;
      for (const cursor of [start, end]) {
        if (cursor && (cursor.epoch !== page.epoch || !Number.isSafeInteger(cursor.seq) || cursor.seq < 1))
          throw new HistoryChanged();
      }
      if (
        (page.hasOlder && !start) ||
        (page.hasNewer && !end) ||
        (start && end && end.seq < start.seq) ||
        (request.direction === "before" && (!end || end.seq >= request.cursor.seq)) ||
        (request.direction === "after" && (!start || start.seq <= request.cursor.seq))
      )
        throw new HistoryChanged();
      if (page.entries.length > limit) {
        // Paseo keeps overlapping projected tool updates together at the tail,
        // even with wholeTurns off. Cutting this span creates an invalid edge
        // for paging forward. Keep its real cursors and bound it to two pages.
        if (policy !== "chat" || request.direction !== "tail" || !start || !end || page.hasNewer)
          throw new HistoryChanged();
        if (page.entries.length > 2 * historyPageSize) {
          if (limit === 1) throw new HistoryChanged();
          limit = 1;
          continue;
        }
      }
      return page;
    } catch (err) {
      if (!(err instanceof Error) || err.message !== "Logical message too large" || limit === 1) throw err;
      // Retry only transport overflow. Never advance the cursor past an oversized record.
      limit = Math.floor(limit / 2);
    }
  }
}

export async function chatWindow<Page extends TimelinePage<{ seqStart: number; seqEnd: number }>>(
  source: HistorySource<Page>,
  id: string,
  request: HistoryRequest,
): Promise<Page> {
  const page = await historyWindow(source, id, request, historyPageSize, "chat");
  if (request.direction !== "after") return page;
  // A single projected row can span multiple pages. Forward reads replay
  // it when its later updates fall in range. Its anchor was already shown.
  const edge = request.cursor.seq;
  const entries = page.entries.filter(row => !(row.seqStart <= edge && row.seqEnd > edge));
  return entries.length === page.entries.length ? page : { ...page, entries };
}
