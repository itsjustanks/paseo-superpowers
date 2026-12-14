import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResumeChat, registerResumeChat } from "../client/resume-chat";
import { bindHistoryHost, openHistory, resumeLocation } from "../client/history-navigation";
import type { ViewProps } from "../client/sidebar-sdk";
import type { Ref } from "../client/sidebar-hierarchy";

const f = vi.hoisted(() => ({
  api: { agents: { ref: vi.fn() } },
  search: vi.fn(),
  refresh: vi.fn(),
  send: vi.fn(),
  refetch: vi.fn(),
}));
vi.mock("@getpaseo/plugin/client", () => ({ usePaseo: () => f.api, useRpc: () => f.search }));
vi.mock("../client/kit", () => ({ Button: "Button", Meta: "Meta", Row: "Row" }));
vi.mock("react-native", () => ({
  View: "View",
  Pressable: "Pressable",
  TextInput: "TextInput",
  Text: "Text",
  ScrollView: "ScrollView",
}));

const workspace = { hostId: "one", id: "wk" } as Ref<"workspace">;
const chat = { hostId: "one", id: "same" } as Ref<"agent">;
const props = { host: { id: "one", label: "First" }, theme: { colors: {} }, params: {} } as any;
const direct = resumeLocation("one", "same", "wk").params;
const agent = { id: "same", workspaceId: "wk", status: "closed", title: "Work in progress" };
const view = {
  navigation: { openAgent: vi.fn(), openWorkspace: vi.fn() },
  dismiss: vi.fn(),
} as unknown as ViewProps;
const openScreen = vi.fn(),
  openPanel = vi.fn();
let off: () => void, tree: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  off = bindHistoryHost("one", { openScreen, openPanel });
  f.api.agents.ref.mockReturnValue({ refresh: f.refresh, timeline: { refetch: f.refetch }, send: f.send });
  f.refresh.mockResolvedValue({ agent });
  f.refetch.mockResolvedValue({
    agentId: agent.id,
    agent,
    entries: [{ seqStart: 40, seqEnd: 40, item: { type: "assistant_message", text: "Original reply" } }],
  });
  f.search.mockResolvedValue({ items: [{ id: agent.id, title: agent.title }] });
});
afterEach(() => {
  if (tree) act(() => tree?.unmount());
  tree = undefined;
  off();
  vi.useRealTimers();
});
async function mount(params: Record<string, string> = {}, host = props.host) {
  await act(async () => {
    tree = create(<ResumeChat {...props} host={host} params={params} />);
  });
}
it("contributes a standalone global action without needing an agent pane", () => {
  const client = { addCommandCenterItem: vi.fn(), openScreen, addScreen: vi.fn() };
  registerResumeChat(client as any);
  expect(client.addScreen.mock.calls[0][0]).toMatchObject({ id: "resume-chat", Component: ResumeChat });
  const action = client.addCommandCenterItem.mock.calls[0][0];
  expect(action.context).toBe("global");
  action.onSelect({ openScreen });
  expect(openScreen).toHaveBeenCalledWith({ screenId: "resume-chat" });
});
it("offers the reader on explicit request and never resolves it on a different host", () => {
  openHistory(view, chat, workspace);
  expect(openScreen).toHaveBeenCalledWith({ screenId: "resume-chat", params: direct });
  expect(openPanel).not.toHaveBeenCalled();
  expect(() => openHistory(view, chat, { ...workspace, hostId: "other" })).toThrow("host is unavailable");
  expect(openScreen).toHaveBeenCalledOnce();
});
it("lets a reader go back to the exact native chat without losing a draft", async () => {
  const navigation = { openAgent: vi.fn(), openWorkspace: vi.fn() };
  await act(async () => {
    tree = create(<ResumeChat {...props} params={direct} navigation={navigation} />);
  });
  const button = () => tree!.root.findByProps({ label: "Open native chat" }).props;
  const type = (text: string) =>
    act(() => tree!.root.findByProps({ accessibilityLabel: "Message this chat" }).props.onChangeText(text));
  type("draft");
  expect(button().disabled).toBe(true);
  expect(navigation.openAgent).not.toHaveBeenCalled();
  type("");
  expect(button().disabled).toBe(false);
  act(() => button().onPress());
  expect(navigation.openAgent).toHaveBeenCalledWith({ serverId: "one", agentId: "same" });
  expect(f.send).not.toHaveBeenCalled();
});
it("opens the exact persisted chat from a direct link without restoring the failed tab or starting a turn", async () => {
  await mount(direct);
  expect(f.refetch).toHaveBeenCalledWith(expect.objectContaining({ wholeTurns: false, limit: 40 }));
  expect(JSON.stringify(tree!.toJSON())).toContain("Original reply");
  expect(f.send).not.toHaveBeenCalled();
  expect(f.search).not.toHaveBeenCalled();
  expect(tree!.root.findAllByProps({ label: "Open native chat" })).toHaveLength(0);
});
it("does not fetch the transcript from another host, even after a stalled metadata read", async () => {
  let resolve!: (data: unknown) => void;
  f.refresh.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await mount(direct);
  await act(async () => {
    tree!.update(<ResumeChat {...props} params={direct} host={{ id: "two", label: "Second" }} />);
  });
  await act(async () => resolve({ agent }));
  expect(f.refresh).toHaveBeenCalledOnce();
  expect(f.refetch).not.toHaveBeenCalled();
  expect(JSON.stringify(tree!.toJSON())).toContain("Second");
});
it("reads the original archived transcript without subscribing, composing or reopening the agent", async () => {
  const archived = { ...agent, archivedAt: "2026-01-03" };
  const subscribe = vi.fn();
  f.api.agents.ref.mockReturnValue({
    refresh: f.refresh,
    timeline: { refetch: f.refetch, subscribe },
    send: f.send,
  });
  f.refresh.mockResolvedValue({ agent: archived });
  // Even if a later snapshot no longer carries the flag, this visit stays read only.
  const navigation = { openAgent: vi.fn(), openWorkspace: vi.fn() };
  await act(async () => {
    tree = create(<ResumeChat {...props} params={direct} navigation={navigation} />);
  });
  expect(tree!.root.findAllByProps({ label: "Open native chat" })).toHaveLength(0);
  expect(f.refetch).toHaveBeenCalledWith(expect.objectContaining({ wholeTurns: false, limit: 40 }));
  expect(JSON.stringify(tree!.toJSON())).toContain("Original reply");
  expect(JSON.stringify(tree!.toJSON())).toContain("Archived chat");
  expect(subscribe).not.toHaveBeenCalled();
  expect(tree!.root.findAllByProps({ accessibilityLabel: "Message this chat" })).toHaveLength(0);
  expect(tree!.root.findAllByProps({ label: "Send" })).toHaveLength(0);
  expect(f.send).not.toHaveBeenCalled();
});
it("lets the owner explicitly open an archived chat by exact ID without including it in search", async () => {
  const id = "00000000-1111-4222-8333-444444444444";
  const archived = { ...agent, id, archivedAt: "2026-01-03" };
  f.search.mockResolvedValue({ items: [] });
  f.refresh.mockResolvedValue({ agent: archived });
  f.refetch.mockResolvedValue({ agent: archived, agentId: id, entries: [] });
  await mount();
  const type = async (q: string) => {
    act(() =>
      tree!.root
        .findByProps({ accessibilityLabel: "Search by title or Paseo chat ID" })
        .props.onChangeText(q),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
  };
  await type(id.slice(0, -1));
  expect(tree!.root.findAllByProps({ label: "Open by ID" })).toHaveLength(0);
  await type(" " + id + " ");
  expect(f.refetch).not.toHaveBeenCalled();
  await act(async () => tree!.root.findByProps({ label: "Open by ID" }).props.onPress());
  expect(f.api.agents.ref.mock.calls.every(([key]) => key === id)).toBe(true);
  expect(JSON.stringify(tree!.toJSON())).toContain("Archived chat");
  expect(f.send).not.toHaveBeenCalled();
});
it.each([
  { archivedAt: "2026", hidden: true },
  { archivedAt: "2026", workspaceId: "different" },
  { background: true },
  { hidden: true },
  { internal: true },
  { id: "another" },
  { workspaceId: "different" },
])("rejects invalid chat metadata %j", async (change) => {
  f.refresh.mockResolvedValueOnce({ agent: { ...agent, ...change } });
  await mount(direct);
  expect(f.refetch).not.toHaveBeenCalled();
  expect(JSON.stringify(tree!.toJSON())).toContain("unavailable");
});
it("searches titles or exact IDs; sends only when explicitly requested to the selected chat", async () => {
  await mount();
  await act(async () => {
    tree!.root
      .findByProps({ accessibilityLabel: "Search by title or Paseo chat ID" })
      .props.onChangeText("same");
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(260);
  });
  expect(f.search).toHaveBeenCalledWith({ query: "same" });
  expect(f.refetch).not.toHaveBeenCalled();
  await act(async () =>
    tree!.root.findByProps({ accessibilityLabel: "Work in progress · same" }).props.onPress(),
  );
  expect(f.send).not.toHaveBeenCalled();
  act(() =>
    tree!.root.findByProps({ accessibilityLabel: "Message this chat" }).props.onChangeText("pick up here"),
  );
  await act(async () => tree!.root.findByProps({ label: "Send" }).props.onPress());
  expect(f.api.agents.ref.mock.calls.every(([id]) => id === "same")).toBe(true);
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.send).toHaveBeenCalledWith(
    "pick up here",
    expect.objectContaining({ activeTurnBehavior: "queue" }),
  );
});
