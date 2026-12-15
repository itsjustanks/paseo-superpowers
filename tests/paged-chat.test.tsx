import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { PagedChat, Conversation } from "../client/paged-chat";
import type { HistoryOptions } from "../shared/history-window";

const f = vi.hoisted(() => ({
  api: { agents: { ref: vi.fn() } },
  send: vi.fn(),
  refresh: vi.fn(),
  refetch: vi.fn(),
  off: vi.fn(),
  watch: vi.fn(),
}));
vi.mock("@getpaseo/plugin/client", () => ({ usePaseo: () => f.api }));
vi.mock("../client/kit", () => ({ Button: "Button", Meta: "Meta", Row: "Row" }));
vi.mock("react-native", () => ({
  ScrollView: "ScrollView",
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  TextInput: "TextInput",
}));
let view: ReactTestRenderer;
const agent = { id: "a", workspaceId: "w", title: "Sample chat" };
const tab = { setTitle: vi.fn(), setModified: vi.fn() };
const props = { workspaceId: "w", agentId: "a", theme: { colors: {} }, host: { id: "h" }, tab };
function page({ direction, wholeTurns, limit }: HistoryOptions) {
  if (wholeTurns !== false || limit > 40) throw Error("Expected bounded history");
  const old = direction === "before";
  const base = old ? 1 : 3;
  return {
    agentId: "a",
    agent,
    epoch: "e",
    hasOlder: !old,
    hasNewer: old,
    startCursor: { epoch: "e", seq: base },
    endCursor: { epoch: "e", seq: base + 1 },
    entries: [
      {
        seqStart: base,
        seqEnd: base,
        item: { type: "tool_call", name: "shell", detail: { command: "samplecommand" } },
      },
      {
        seqStart: base + 1,
        seqEnd: base + 1,
        item: { type: "assistant_message", text: old ? "Previous reply" : "Final reply" },
      },
    ],
  };
}
async function render() {
  await act(async () => {
    view = create(<PagedChat {...(props as any)} />);
  });
}
const button = (label: string) => view.root.findByProps({ label }).props;
const input = () => view.root.findByProps({ accessibilityLabel: "Message this chat" }).props;
const draft = (s: string) =>
  act(() => {
    input().onChangeText(s);
  });
const visible = () => JSON.stringify(view.toJSON());
const click = async (label: string) =>
  act(async () => {
    button(label).onPress();
  });
beforeEach(() => {
  vi.useFakeTimers();
  f.refetch.mockReset().mockImplementation(async (o: HistoryOptions) => page(o));
  f.refresh.mockReset().mockResolvedValue({ agent });
  f.send.mockReset().mockResolvedValue(undefined);
  f.off.mockClear();
  f.watch.mockReset().mockReturnValue(f.off);
  f.api.agents.ref.mockReturnValue({
    send: f.send,
    refresh: f.refresh,
    timeline: { refetch: f.refetch, subscribe: f.watch },
  });
});
afterEach(() => {
  if (view) act(() => view.unmount());
  vi.useRealTimers();
});
it("loads only the last page, folds tools and keeps the draft while browsing earlier entries", async () => {
  await render();
  expect(tab.setTitle).toHaveBeenCalledWith("Sample chat");
  expect(visible()).toContain("Final reply");
  expect(visible()).not.toContain("samplecommand");
  act(() => view.root.findByProps({ "aria-expanded": false }).props.onPress());
  expect(visible()).toContain("shell");
  act(() => view.root.findByProps({ "aria-expanded": false }).props.onPress());
  expect(visible()).toContain("samplecommand");
  draft("my draft");
  await click("Older");
  expect(tab.setModified).toHaveBeenCalledWith(true);
  expect(f.refetch.mock.calls.at(-1)?.[0]).toMatchObject({
    cursor: { seq: 3 },
    direction: "before",
    wholeTurns: false,
  });
  expect(visible()).toContain("Previous reply");
  expect(visible()).not.toContain("Final reply");
  await act(async () => {
    f.watch.mock.calls[0][0]({ event: { type: "text_delta" } });
    await vi.advanceTimersByTimeAsync(1500);
  });
  expect(f.refetch).toHaveBeenCalledTimes(2);
  await click("Newer");
  expect(visible()).toContain("Final reply");
  expect(input().value).toBe("my draft");
  expect(f.send).not.toHaveBeenCalled();
});
it("coalesces live updates and releases the subscription on teardown", async () => {
  await render();
  await act(async () => {
    for (let i = 0; i < 100; i++) f.watch.mock.calls[0][0]({ event: { type: "text_delta" } });
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.refetch).toHaveBeenCalledTimes(2);
  act(() => view.unmount());
  expect(f.off).toHaveBeenCalledOnce();
});
it("continues the same agent only on send and reuses its idempotency key if delivery is uncertain", async () => {
  await render();
  draft("please continue");
  f.send.mockRejectedValueOnce(Error("offline"));
  await act(async () => {
    button("Send").onPress();
    button("Send").onPress();
  });
  expect(f.send).toHaveBeenCalledOnce();
  expect(input().value).toBe("please continue");
  expect(visible()).toContain("Delivery unconfirmed");
  await click("Send");
  expect(f.api.agents.ref).toHaveBeenCalledWith("a");
  expect(f.send.mock.calls[0]).toEqual([
    "please continue",
    { messageId: expect.any(String), activeTurnBehavior: "queue" },
  ]);
  expect(f.send.mock.calls[1]).toEqual(f.send.mock.calls[0]);
  expect(input().value).toBe("");
});
it.each([{ archivedAt: "yesterday" }, { workspaceId: "other" }, { id: "b" }, { pendingPermissions: [{}] }])(
  "refuses an invalid send after refresh %o",
  async (mismatch) => {
    await render();
    draft("draft");
    f.refresh.mockResolvedValue({ agent: { ...agent, ...mismatch } });
    await click("Send");
    expect(f.send).not.toHaveBeenCalled();
    expect(input().value).toBe("draft");
  },
);
it("keeps an unsent draft available to copy if the chat is archived while reading", async () => {
  await render();
  draft("unfinished note");
  f.refetch.mockImplementationOnce((o: HistoryOptions) => ({
    ...page(o),
    agent: { ...agent, archivedAt: "2026-01-01" },
  }));
  await click("Latest");
  expect(visible()).toContain("Archived chat");
  expect(visible()).toContain("unfinished note");
  expect(view.root.findAllByProps({ label: "Send" })).toHaveLength(0);
  expect(f.send).not.toHaveBeenCalled();
});
it.each(["hidden", "internal", "background"])("rejects a page that becomes %s", async (flag) => {
  f.refetch.mockImplementationOnce((o: HistoryOptions) => ({
    ...page(o),
    agent: { ...agent, [flag]: true },
  }));
  await render();
  expect(visible()).not.toContain("Final reply");
  expect(button("Send").disabled).toBe(true);
});
it("fails closed on a changed workspace, offers a retry, and lets the user load the right chat", async () => {
  f.refetch.mockImplementationOnce((o: HistoryOptions) => ({
    ...page(o),
    agent: { ...agent, workspaceId: "other" },
  }));
  await render();
  expect(visible()).not.toContain("Final reply");
  expect(button("Send").disabled).toBe(true);
  await click("Latest");
  expect(visible()).toContain("Final reply");
});

it("prepends while reading, preserves the viewport and draft, and does not fetch live history over backscroll", async () => {
  const scrollTo = vi.fn();
  await act(async () => {
    view = create(<Conversation {...(props as any)} />, {
      createNodeMock: (node) =>
        String(node.type) === "ScrollView" ? { scrollTo, scrollToEnd: vi.fn() } : {},
    });
  });
  const scroll = (y: number) =>
    view.root.findByProps({ accessibilityLabel: "Conversation history" }).props.onScroll({
      nativeEvent: {
        contentOffset: { y },
        layoutMeasurement: { height: 200 },
        contentSize: { height: 1300 },
      },
    });
  draft("still typing");
  await act(async () => {
    scroll(800);
    scroll(16);
    scroll(2);
  });
  expect(f.refetch).toHaveBeenCalledTimes(2);
  expect(visible()).toContain("Previous reply");
  expect(visible()).toContain("Final reply");
  expect(input().value).toBe("still typing");
  const part = view.root.findAllByType("View" as never).find((n) => n.props.onLayout)!;
  await act(async () => part.props.onLayout({ nativeEvent: { layout: { height: 422, y: 0 } } }));
  expect(scrollTo).toHaveBeenCalledWith({ y: 438, animated: false });
  await act(async () => {
    f.watch.mock.calls[0][0]({ event: { type: "text_delta" } });
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.refetch).toHaveBeenCalledTimes(2);
  expect(button("New activity · Latest")).toBeDefined();
  expect(input().value).toBe("still typing");
});

it("provides an explicit earlier button for short, collapsed content and discards old pages on rewind", async () => {
  await act(async () => {
    view = create(<Conversation {...(props as any)} />);
  });
  await click("Load earlier messages");
  expect(visible()).toContain("Previous reply");
  expect(visible()).toContain("Beginning of chat");
  await act(async () => f.watch.mock.calls[0][0]({ event: { type: "rewind" } }));
  expect(visible()).not.toContain("Previous reply");
  expect(visible()).toContain("Final reply");
});

it("retains a linked 52-row tail and fetches older history from the original cursor", async () => {
  const tail = page({ direction: "tail", wholeTurns: false, limit: 40, projection: "projected" });
  const entries = Array.from({ length: 52 }, (_, i) => ({
    seqStart: i + 3,
    seqEnd: i + 3,
    item: { type: "assistant_message", text: "Linked reply " + (i + 1) },
  }));
  f.refetch.mockResolvedValueOnce({ ...tail, entries, endCursor: { epoch: "e", seq: 54 } });
  await render();
  expect(visible()).toContain("Linked reply 1");
  expect(visible()).toContain("Linked reply 52");
  await click("Older");
  expect(f.refetch.mock.calls[1][0]).toMatchObject({ direction: "before", cursor: tail.startCursor });
  expect(visible()).toContain("Previous reply");
});
