import { describe, expect, it, vi } from "vitest";
import { historyWindow, HistoryChanged, type HistoryOptions } from "../shared/history-window";
import { needsPaging } from "../server/history-route";
import { readRecentTurn } from "../server/completion/read-turn";
import { bindHistoryHost, openSidebarChat, cancelPendingOpen } from "../client/history-navigation";
import type { ViewProps } from "../client/sidebar-sdk";
import type { Ref } from "../client/sidebar-hierarchy";

const cursor = (seq: number) => ({ epoch: "e", seq });
const entry = (seq: number, turnId = "a") => ({
  seqStart: seq,
  seqEnd: seq,
  turnId,
  item: { type: "assistant_message", text: "row " + seq },
});
const agent = { id: "a", workspaceId: "w" };
function fixture(total: number, short = false) {
  return {
    refetch: vi.fn(async ({ direction, cursor: c, limit, wholeTurns }: HistoryOptions) => {
      expect(wholeTurns).toBe(false);
      expect(limit).toBeLessThanOrEqual(40);
      const end =
        direction === "before" ? c.seq - 1 : direction === "after" ? Math.min(c.seq + limit, total) : total;
      const start = direction === "after" ? c.seq + 1 : Math.max(1, end - limit + 1);
      return {
        agentId: "a",
        agent,
        epoch: "e",
        startCursor: cursor(start),
        endCursor: cursor(end),
        hasOlder: start > 1,
        hasNewer: end < total,
        entries: Array.from({ length: end - start + 1 }, (_, i) =>
          entry(start + i, short ? String(Math.floor((start + i) / 80)) : "a"),
        ),
      };
    }),
  };
}
describe("bounded timeline pages", () => {
  it("walks every row once and comes back to the latest reply", async () => {
    const source = fixture(133);
    let page = await historyWindow(source, "a", { direction: "tail" });
    const seq = () => page.entries.map((r) => r.seqStart);
    const latest = seq();
    const seen = seq();
    while (page.hasOlder) {
      page = await historyWindow(source, "a", { direction: "before", cursor: page.startCursor });
      seen.unshift(...seq());
    }
    expect(seen).toEqual(Array.from({ length: 133 }, (_, i) => i + 1));
    while (page.hasNewer) page = await historyWindow(source, "a", { direction: "after", cursor: page.endCursor });
    expect(page.entries.at(-1)?.seqStart).toEqual(latest.at(-1));
  });
  it("steps down after a size error without skipping or moving the cursor", async () => {
    const f = fixture(200);
    f.refetch
      .mockRejectedValueOnce(Error("Logical message too large"))
      .mockRejectedValueOnce(Error("Logical message too large"));
    const page = await historyWindow(f, "a", { direction: "before", cursor: cursor(90) });
    expect(f.refetch.mock.calls.map(([o]) => [o.limit, o.cursor?.seq])).toEqual([
      [40, 90],
      [20, 90],
      [10, 90],
    ]);
    expect(page.endCursor.seq).toBe(89);
  });
  it("stops at one row and never retries unrelated errors", async () => {
    const f = fixture(100);
    f.refetch.mockRejectedValue(Error("Logical message too large"));
    await expect(historyWindow(f, "a", { direction: "tail" })).rejects.toThrow("too large");
    expect(f.refetch.mock.calls.map(([o]) => o.limit)).toEqual([40, 20, 10, 5, 2, 1]);
    f.refetch.mockClear().mockRejectedValue(Error("denied"));
    await expect(historyWindow(f, "a", { direction: "tail" })).rejects.toThrow("denied");
    expect(f.refetch).toHaveBeenCalledOnce();
  });
  it.each([
    { epoch: "other" },
    { agentId: "b" },
    { staleCursor: true },
    { gap: true },
    { reset: true },
    { endCursor: cursor(90) },
    { startCursor: cursor(91) },
  ])("rejects a changed or overlapping response %o", async (patch) => {
    const f = fixture(100);
    const source = { refetch: async (o: HistoryOptions) => ({ ...(await f.refetch(o)), ...patch }) };
    await expect(historyWindow(source, "a", { direction: "before", cursor: cursor(90) })).rejects.toThrow(
      HistoryChanged,
    );
  });
  it("chooses pages for an enormous turn even with a trailing unscoped recap", async () => {
    const f = fixture(95000);
    const source = {
      refetch: async (o: HistoryOptions) => {
        const page = await f.refetch(o);
        if (!page.hasNewer) page.entries.at(-1)!.turnId = "";
        return page;
      },
    };
    expect(await needsPaging(source, "a", "w")).toBe(true);
    expect(f.refetch.mock.calls.map(([o]) => o.limit)).toEqual([1, 40, 1]);
    expect(await needsPaging(f, "a", "other")).toBe(false);
    expect(await needsPaging(fixture(95000, true), "a", "w")).toBe(false);
    const small = fixture(89);
    expect(await needsPaging(small, "a", "w")).toBe(false);
    expect(small.refetch).toHaveBeenCalledOnce();
  });
  it("keeps reports partial for oversized turns, complete for small turns and rejects superseded ones", async () => {
    const f = fixture(95000);
    const result = await readRecentTurn(f, "a", "a");
    expect(result?.partial).toBe(true);
    expect(result?.items).toHaveLength(512);
    expect(result?.items.at(-1)?.text).toEqual("row 95000");
    expect(f.refetch).toHaveBeenCalledTimes(13);
    expect(await readRecentTurn(fixture(41), "a", "b")).toBeNull();
    expect((await readRecentTurn(fixture(41), "a", "a"))?.items).toHaveLength(41);
    expect((await readRecentTurn(fixture(170, true), "a", "2"))?.items).toHaveLength(11);
  });
});
it("opens a host-bound panel automatically, leaves ordinary chats native and ignores a late navigation", async () => {
  const ref = { hostId: "h", id: "a" } as Ref<"agent">,
    ws = { hostId: "h", id: "w" } as Ref<"workspace">;
  const navigation = { openAgent: vi.fn(), openWorkspace: vi.fn() };
  const view = { navigation, dismiss: vi.fn() } as unknown as ViewProps;
  const openPanel = vi.fn(),
    rpc = vi.fn().mockResolvedValueOnce({ paged: true }).mockResolvedValueOnce({ paged: false });
  const dispose = bindHistoryHost("h", { openPanel, rpc });
  try {
    await openSidebarChat(view, ref, ws);
    expect(openPanel).toHaveBeenCalledWith("paged-chat", {
      agentId: "a",
      workspaceId: "w",
      location: "workspace",
    });
    expect(navigation.openAgent).not.toHaveBeenCalled();
    await openSidebarChat(view, ref, ws);
    expect(navigation.openAgent).toHaveBeenCalledWith(ref);
    rpc.mockResolvedValue({ paged: true });
    const pending = openSidebarChat(view, ref, ws);
    cancelPendingOpen();
    await pending;
    expect(openPanel).toHaveBeenCalledOnce();
  } finally {
    dispose();
  }
});
