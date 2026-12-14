import {
  historyWindow,
  type HistoryRequest,
  type HistorySource,
  type TimelinePage,
} from "../../shared/history-window";
import { exactTurn, type TurnPage, type TurnItem } from "./turn";

type Page = TimelinePage<TurnPage["entries"][number]>;

// Bound both the work and retained data. The recap already summarizes at most
// 512 rows. A partial sample must never be used to start a CI continuation.
export async function readRecentTurn(source: HistorySource<Page>, agentId: string, turnId: string) {
  let request: HistoryRequest = { direction: "tail" };
  const entries: TurnPage["entries"][number][] = [];
  let characters = 0;
  for (let count = 0; count < 13; count++) {
    const page: Page = await historyWindow(source, agentId, request);
    const rows = page.entries;
    let boundary = false;
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (row.item.type === "plugin") continue;
      if (row.turnId !== turnId && (row.turnId || row.item.type === "user_message")) {
        boundary = true;
        break;
      }
      if (row.turnId !== turnId) continue;
      const size = JSON.stringify(row.item).length;
      if (entries.length === 512 || characters + size > 4_000_000) return result(true);
      entries.unshift(row);
      characters += size;
    }
    if (boundary || !page.hasOlder) return result(false);
    if (!page.startCursor || !rows.length) return result(true);
    request = { direction: "before", cursor: page.startCursor };
  }
  return result(true);

  function result(partial: boolean): { items: TurnItem[]; partial: boolean } | null {
    const items = exactTurn({ agentId, entries }, agentId, turnId);
    return items?.length ? { items, partial } : null;
  }
}
