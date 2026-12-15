import { historyPageSize, HistoryChanged, type HistoryRequest, type TimelinePage } from "./history-window";

// Keep at most 240 rows in the view. Eviction always leaves a server-issued
// cursor on the adjacent page so either direction can be loaded again.
const capacity = 6;
function bounded<P extends TimelinePage<unknown>>(pages: P[], loadingOlder: boolean) {
  let count = pages.reduce((n, page) => n + page.entries.length, 0);
  while (pages.length > capacity || count > capacity * historyPageSize) {
    const removed = loadingOlder ? pages.pop() : pages.shift();
    if (!removed) break;
    count -= removed.entries.length;
  }
  return pages;
}
export function stackPages<P extends TimelinePage<unknown>>(
  pages: readonly P[],
  next: P,
  request: HistoryRequest,
): P[] {
  if (!pages.length || request.direction === "tail") {
    const last = pages.at(-1);
    if (
      last &&
      next.epoch &&
      last.epoch === next.epoch &&
      last.agentId === next.agentId &&
      next.startCursor &&
      next.startCursor.seq === last.startCursor?.seq &&
      next.hasOlder
    )
      return bounded([...pages.slice(0, -1), next], false);
    return [next];
  }
  const before = request.direction === "before";
  const edge = before ? pages[0] : pages[pages.length - 1];
  const cursor = before ? edge.startCursor : edge.endCursor;
  if (
    !cursor ||
    cursor.seq !== request.cursor.seq ||
    cursor.epoch !== request.cursor.epoch ||
    edge.agentId !== next.agentId ||
    edge.epoch !== next.epoch ||
    next.entries.length === 0
  )
    throw new HistoryChanged();
  return bounded(before ? [next, ...pages] : [...pages, next], before);
}
