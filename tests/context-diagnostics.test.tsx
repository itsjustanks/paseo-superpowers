import { environmentManager, focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { AgentControlsSettings } from "../client/agent-controls";
import { AGENT_CONTROLS_DEFAULTS, agentControlsDiagnostics } from "../shared/agent-controls";
import { CONTEXT_HANDOFF, contextDiagnostics, type ContextDiagnostics } from "../shared/context-diagnostics";

const fixture = vi.hoisted(() => ({ context: vi.fn(), copy: vi.fn(async (_text: string) => true) }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => contract.name === contextDiagnostics.name
    ? fixture.context
    : async () => agentControlsDiagnostics.output.parse({
      settingsReady: true, limits: [], running: 0, runningCountComplete: true, gitThrottle: null, context: null, errors: [],
    }),
  useSettings: () => ({ status: "ready", values: AGENT_CONTROLS_DEFAULTS, revision: "r1", saving: false }),
}));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  SettingsSection: "SettingsSection", SettingsCard: "SettingsCard", SettingsAction: "SettingsAction",
  SettingsSelect: "SettingsSelect", SettingsInput: "SettingsInput",
}));
vi.mock("../client/kit", () => ({ Meta: "Meta", Note: "Note", SPACE: { row: 8 } }));
vi.mock("../client/feedback", () => ({ copyToClipboard: fixture.copy }));

it("refreshes the selected chat automatically, dismisses one warning episode, and copies only a blank outline", async () => {
  vi.useFakeTimers();
  environmentManager.setIsServer(() => false);
  const client = new QueryClient();
  let ui: ReactTestRenderer | undefined;
  const high: ContextDiagnostics = {
    reading: { provider: "codex", model: "reported-model", used: 85, maximum: 100, percent: 85, change: 12, cachedInput: null, evidence: null, skills: { locations: 91, extra: 78, partial: true } },
    warning: { id: "first", threshold: 80 },
  };
  fixture.context.mockResolvedValue(high);
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const label = "Dismiss this context warning";
  try {
    await act(async () => {
      ui = create(<QueryClientProvider client={client}>
        <AgentControlsSettings theme={{ colors: {} } as never} host={{ id: "host", label: "Host" }} agentId="selected-chat" />
      </QueryClientProvider>);
    });
    await advance(2);
    expect(fixture.context).toHaveBeenCalledExactlyOnceWith({ agentId: "selected-chat" });
    expect(JSON.stringify(ui!.toJSON())).toContain("+12 tokens");
    expect(JSON.stringify(ui!.toJSON())).toContain("13 distinct names across 91 locations · partial scan");
    await act(async () => ui!.root.findByProps({ label: "Handoff outline for a fresh chat" }).props.onPress());
    expect(fixture.copy).toHaveBeenCalledExactlyOnceWith(CONTEXT_HANDOFF);
    await act(async () => ui!.root.findByProps({ label }).props.onPress());
    await advance(15_002);
    expect(fixture.context).toHaveBeenCalledTimes(2);
    expect(ui!.root.findAllByProps({ label })).toHaveLength(0);
    fixture.context.mockResolvedValue({ ...high, warning: { id: "next", threshold: 80 } });
    await advance(15_002);
    expect(ui!.root.findAllByProps({ label })).toHaveLength(1);
    await act(async () => focusManager.setFocused(false));
    await advance(30_000);
    expect(fixture.context).toHaveBeenCalledTimes(3);
    await act(async () => ui!.unmount());
    ui = undefined;
    focusManager.setFocused(true);
    await advance(30_000);
    expect(fixture.context).toHaveBeenCalledTimes(3);
  } finally {
    if (ui) await act(async () => ui?.unmount());
    client.clear();
    focusManager.setFocused(undefined);
    environmentManager.setIsServer(() => true);
    vi.useRealTimers();
  }
});
