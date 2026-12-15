import { describe, expect, it, vi } from "vitest";
import { chatWindow, historyWindow, HistoryChanged, type HistoryOptions } from "../shared/history-window";
import { registerHistoryRoute } from "../server/history-route";
import { readRecentTurn } from "../server/completion/read-turn";
import { bindHistoryHost, openHistory } from "../client/history-navigation";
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
    while (page.hasNewer)
      page = await historyWindow(source, "a", { direction: "after", cursor: page.endCursor });
    expect(page.entries.at(-1)?.seqStart).toEqual(latest.at(-1));
  });
  it("keeps expanded coverage spans exclusive to chat tails and retries a very large tail only once", async () => {
    const f = fixture(200);
    const expanded = await f.refetch({ direction: "tail", limit: 40, projection: "projected", wholeTurns: false });
    expanded.entries = Array.from({ length: 52 }, (_, i) => entry(i + 149));
    expanded.startCursor = cursor(149);
    const source = { refetch: vi.fn().mockResolvedValue(expanded) };
    expect(await chatWindow(source, "a", { direction: "tail" })).toBe(expanded);
    await expect(historyWindow(source, "a", { direction: "tail" })).rejects.toThrow(HistoryChanged);
    await expect(chatWindow(source, "a", { direction: "before", cursor: cursor(201) })).rejects.toThrow(HistoryChanged);
    const tooWide = { ...expanded, startCursor: cursor(120), entries: Array.from({ length: 81 }, (_, i) => entry(i + 120)) };
    const refetch = vi.fn().mockResolvedValue(tooWide);
    await expect(chatWindow({ refetch }, "a", { direction: "tail" })).rejects.toThrow(HistoryChanged);
    expect(refetch.mock.calls.map(([o]) => o.limit)).toEqual([40, 1]);
    refetch.mockResolvedValueOnce({ ...expanded, reset: true });
    await expect(chatWindow({ refetch }, "a", { direction: "tail" })).rejects.toThrow(HistoryChanged);
  });
  it("keeps server cursors but shows a projected update spanning two forward pages only once", async () => {
    const reply = { ...entry(11), seqEnd: 57 };
    const f = fixture(60);
    const source = {
      refetch: async (options: HistoryOptions) => {
        const page = await f.refetch(options);
        if (page.startCursor.seq === 11) page.entries[0] = reply;
        else page.entries.unshift(reply);
        return page;
      },
    };
    const initial = await chatWindow(source, "a", { direction: "after", cursor: cursor(10) });
    const next = await chatWindow(source, "a", { direction: "after", cursor: initial.endCursor });
    expect([...initial.entries, ...next.entries].map(r => r.seqStart)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 11),
    );
    expect(next.startCursor).toEqual(cursor(51));
    expect(next.endCursor).toEqual(cursor(60));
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
  it("keeps cached clients on native chat without requesting any timeline", async () => {
    const handle = vi.fn();
    registerHistoryRoute({ handle } as any);
    const ref = vi.fn();
    const result = await handle.mock.calls[0][1](
      { agentId: "a", workspaceId: "w" },
      { paseo: { agents: { ref } } },
    );
    expect(result).toEqual({ paged: false });
    expect(ref).not.toHaveBeenCalled();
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
it("opens the workspace panel on explicit request for hosts without screens", () => {
  const ref = { hostId: "h", id: "a" } as Ref<"agent">,
    ws = { hostId: "h", id: "w" } as Ref<"workspace">;
  const view = { dismiss: vi.fn() } as unknown as ViewProps;
  const openPanel = vi.fn();
  const dispose = bindHistoryHost("h", { openPanel });
  try {
    openHistory(view, ref, ws);
    expect(openPanel).toHaveBeenCalledWith("paged-chat", {
      agentId: "a",
      workspaceId: "w",
      location: "workspace",
    });
    expect(view.dismiss).toHaveBeenCalledOnce();
  } finally {
    dispose();
  }
});
