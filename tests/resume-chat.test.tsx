import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResumeChat, registerResumeChat } from "../client/resume-chat";
import {
  bindHistoryHost,
  openSidebarChat,
  openSidebarWorkspace,
  resumeLocation,
} from "../client/history-navigation";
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
  openPanel = vi.fn(),
  rpc = vi.fn();
const layout = {
  focusedTabId: "selected",
  tabs: [
    { id: "other", panelId: "paseo/agent", params: { agentId: "other" } },
    { id: "selected", panelId: "paseo/agent", params: { agentId: "same" } },
  ],
};
let state = layout;
let off: () => void, tree: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  rpc.mockResolvedValue({ paged: true });
  state = layout;
  off = bindHistoryHost("one", { openScreen, openPanel, rpc, workspaceLayout: () => ({ get: () => state }) });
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
it("checks the focused restored chat, not its siblings; bypasses workspace mount on a long turn", async () => {
  await openSidebarWorkspace(view, workspace);
  expect(rpc).toHaveBeenCalledWith(expect.anything(), { workspaceId: "wk", agentId: "same" });
  expect(openScreen).toHaveBeenCalledWith({ screenId: "resume-chat", params: direct });
  expect(view.navigation.openWorkspace).not.toHaveBeenCalled();
  await openSidebarChat(view, chat, workspace);
  expect(openScreen).toHaveBeenCalledTimes(2);
  expect(openPanel).not.toHaveBeenCalled();
});
it("does not redirect a changed tab, file, or ordinary conversation", async () => {
  const pending = openSidebarWorkspace(view, workspace);
  state = { ...layout, focusedTabId: "other" };
  await pending;
  state = { ...layout, tabs: layout.tabs.map((t) => ({ ...t, panelId: "paseo/file" })) };
  await openSidebarWorkspace(view, workspace);
  state = layout;
  rpc.mockResolvedValueOnce({ paged: false });
  await openSidebarWorkspace(view, workspace);
  expect(openScreen).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(view.navigation.openWorkspace).toHaveBeenCalledTimes(3);
});
it("opens the exact persisted chat from a direct link without restoring the failed tab or starting a turn", async () => {
  await mount(direct);
  expect(f.refetch).toHaveBeenCalledWith(expect.objectContaining({ wholeTurns: false, limit: 40 }));
  expect(JSON.stringify(tree!.toJSON())).toContain("Original reply");
  expect(f.send).not.toHaveBeenCalled();
  expect(f.search).not.toHaveBeenCalled();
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
it.each([
  { archivedAt: "2026" },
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
    tree!.root.findByProps({ accessibilityLabel: "Search by title or Paseo chat ID" }).props.onChangeText("same");
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(260);
  });
  expect(f.search).toHaveBeenCalledWith({ query: "same" });
  expect(f.refetch).not.toHaveBeenCalled();
  await act(async () => tree!.root.findByProps({ accessibilityLabel: "Work in progress · same" }).props.onPress());
  expect(f.send).not.toHaveBeenCalled();
  act(() =>
    tree!.root.findByProps({ accessibilityLabel: "Message this chat" }).props.onChangeText("pick up here"),
  );
  await act(async () => tree!.root.findByProps({ label: "Send" }).props.onPress());
  expect(f.api.agents.ref.mock.calls.every(([id]) => id === "same")).toBe(true);
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.send).toHaveBeenCalledWith("pick up here", expect.objectContaining({ activeTurnBehavior: "queue" }));
});
