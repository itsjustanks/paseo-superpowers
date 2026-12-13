import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({
  state: { status: "ready", revision: "one", saving: false, saveError: null, values: { enabled: true, automaticSuggestions: true, maxMatches: 3, maxBytes: 2048 }, save: vi.fn() },
  access: vi.fn(),
  preview: vi.fn(async () => ({ matches: [{ name: "vercel", description: "Deploy applications", path: "/skills/vercel/SKILL.md", scope: "user", score: 3, terms: ["vercel"] }], note: "One scoped match", truncated: false })),
}));
vi.mock("@getpaseo/plugin/client", () => ({ useSettings: () => f.state, useRpc: () => f.preview, useComposers: f.access }));
vi.mock("react-native", () => ({ ScrollView: "ScrollView", View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ ComposerPill: "ComposerPill", SettingsCard: "SettingsCard", SettingsSection: "SettingsSection", SettingsSelect: "SettingsSelect" }));
vi.mock("../client/kit", () => ({ Button: "Button", Meta: "Meta", Note: "Note", SPACE: { md: 16, row: 8, xs: 4 } }));
const { registerMatchingClient, SkillMatchingSettings } = await import("../client/request-matching");
let ui: ReactTestRenderer;
afterEach(async () => {
  await act(async () => ui?.unmount());
  vi.useRealTimers();
  vi.clearAllMocks();
  f.state.revision = "one";
  f.state.values.enabled = true;
  f.state.values.automaticSuggestions = true;
});
const props = { agentId: "chat", workspaceId: "workspace", host: { id: "host" }, theme: { colors: {} } };
async function setup(composers = true, surface = "panel") {
  const contributions = new Map<string, any>(); const remove = vi.fn();
  const openPanel = vi.fn();
  const register = (kind: string) => (p: unknown) => { contributions.set(kind, p); return remove; };
  const client: any = { addWorkspacePanel: register("panel"), addCommandCenterItem: register("command"), addSlashCommand: register("slash") };
  if (surface === "pill") { client.addComposerPillItem = register("pill"); client.openPanel = openPanel; }
  const draft = { context: "agent", prompt: "Deploy Vercel", setPrompt: vi.fn((text: string) => { draft.prompt = text; }) };
  let focused: typeof draft | undefined = draft;
  f.access.mockImplementation((selector: { focused?: boolean; agentId?: string }) =>
    selector.focused ? (focused ? [focused] : []) : selector.agentId === "chat" ? [draft] : []);
  if (composers) client.composers = f.access;
  const dispose = registerMatchingClient(client);
  const render = (kind = surface) => {
    const Surface = contributions.get(kind).Component;
    return <Surface {...props} />;
  };
  await act(async () => { ui = create(render()); });
  return { contributions, dispose, remove, draft, render, openPanel, blur: () => { focused = undefined; }, focus: () => { focused = draft; } };
}
const press = (label: string) => act(async () => { await ui.root.findByProps({ label }).props.onPress(); });
it("opens a scoped preview, shows metadata, and changes only the draft after consent", async () => {
  const f = await setup(); expect(f.draft.setPrompt).not.toHaveBeenCalled();
  const openPanel = vi.fn(); f.contributions.get("command").onSelect({ agent: { id: "chat" }, openPanel }); expect(openPanel).toHaveBeenCalledWith("skill-matching", { location: "explorer" });
  await press("Preview current draft"); expect(JSON.stringify(ui.toJSON())).toContain("Deploy applications");
  expect(f.draft.setPrompt).not.toHaveBeenCalled();
  await press("Add selected references to draft"); expect(f.draft.setPrompt).toHaveBeenCalledOnce();
  expect(f.draft.prompt).toContain("Deploy Vercel\n\nSelected skill references");
  f.dispose(); expect(f.remove).toHaveBeenCalledTimes(3);
});
it("does not apply a preview after the human edits the draft", async () => {
  const f = await setup(); await press("Preview current draft"); f.draft.prompt = "New request";
  await press("Add selected references to draft"); expect(f.draft.setPrompt).not.toHaveBeenCalled();
  expect(JSON.stringify(ui.toJSON())).toContain("draft or focus changed");
});
it("shows a useful fallback on clients without scoped composer support", async () => {
  await setup(false); expect(JSON.stringify(ui.toJSON())).toContain("no scoped composer API"); expect(f.preview).not.toHaveBeenCalled();
});
it("saves independent matching settings with revision protection", async () => {
  await act(async () => { ui = create(<SkillMatchingSettings theme={{ colors: {} } as any} />); });
  await act(async () => ui.root.findByProps({ label: "Matching" }).props.onValueChange("off"));
  expect(f.state.save).toHaveBeenCalledWith({ enabled: false, automaticSuggestions: true, maxMatches: 3, maxBytes: 2048 }, "one");
  await act(async () => ui.root.findByProps({ label: "Automatic draft suggestions" }).props.onValueChange("off"));
  expect(f.state.save).toHaveBeenCalledWith({ enabled: true, automaticSuggestions: false, maxMatches: 3, maxBytes: 2048 }, "one");
});
it("captures text before the asynchronous preview and respects deletion during that read", async () => {
  const { draft } = await setup();
  const result = { matches: [{ name: "vercel", description: "Deploy", path: "/skills/vercel/SKILL.md", scope: "user", score: 3, terms: ["vercel"] }], note: "Scoped", truncated: false };
  let finish!: (value: typeof result) => void;
  f.preview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => { ui.root.findByProps({ label: "Preview current draft" }).props.onPress(); });
  draft.prompt = "";
  await act(async () => { finish(result); });
  await press("Add selected references to draft");
  expect(draft.setPrompt).not.toHaveBeenCalled();
});
it("previews slash arguments explicitly and retains the preview across panel rerenders", async () => {
  const { draft, contributions } = await setup(); draft.prompt = "";
  const openPanel = vi.fn();
  contributions.get("slash").onSubmit({ agent: { id: "chat" }, args: "Deploy Vercel from slash", openPanel });
  const Panel = contributions.get("panel").Component;
  const render = () => <Panel agentId="chat" host={{ id: "host" }} theme={{ colors: {} }} />;
  await act(async () => ui.update(render()));
  expect(f.preview).not.toHaveBeenCalled(); expect(draft.setPrompt).not.toHaveBeenCalled();
  await press("Preview current draft");
  expect(f.preview).toHaveBeenCalledWith({ agentId: "chat", prompt: "Deploy Vercel from slash", refresh: false });
  await act(async () => ui.update(render()));
  await press("Add selected references to draft");
  expect(draft.prompt).toContain("Deploy Vercel from slash\n\nSelected skill references");
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const pill = () => ui.root.findAllByProps({ title: "Review suggested skills" });

it("debounces edits, reuses a lexical query, and opens the same review for explicit selection", async () => {
  vi.useFakeTimers();
  const { render, draft, openPanel, dispose, remove } = await setup(true, "pill");
  await advance(600);
  draft.prompt = " Deploy Vercel applications! ";
  await act(async () => ui.update(render()));
  await advance(600);
  expect(f.preview).not.toHaveBeenCalled();
  await advance(150);
  expect(f.preview).toHaveBeenCalledExactlyOnceWith({ agentId: "chat", prompt: "deploy vercel applications", automatic: { revision: "one" } });
  expect(pill().length).toBeGreaterThan(0);
  draft.prompt = "Deploy Vercel applications?";
  await act(async () => ui.update(render()));
  expect(pill()).toHaveLength(0);
  await advance(750);
  expect(f.preview).toHaveBeenCalledOnce();
  await act(async () => pill()[0].props.onPress());
  expect(openPanel).toHaveBeenCalledExactlyOnceWith("skill-matching", { workspaceId: "workspace", agentId: "chat", location: "explorer" });
  await act(async () => ui.update(render("panel")));
  expect(f.preview).toHaveBeenCalledOnce();
  expect(draft.setPrompt).not.toHaveBeenCalled();
  expect(ui.root.findByProps({ label: "Add selected references to draft" }).props.disabled).toBe(true);
  await press("+ vercel");
  await press("Add selected references to draft");
  expect(draft.prompt).toContain("Deploy Vercel applications?\n\nSelected skill references");
  dispose();
  expect(remove).toHaveBeenCalledTimes(4);
});

it("suppresses automatic requests when off, unfocused, trivial, or already reviewed", async () => {
  vi.useFakeTimers();
  f.state.values.enabled = false;
  const { render, draft, blur, focus } = await setup(true, "pill");
  const update = () => act(async () => ui.update(render()));
  await advance(1000);
  f.state.values.enabled = true;
  f.state.values.automaticSuggestions = false;
  await update(); await advance(1000);
  f.state.values.automaticSuggestions = true;
  blur();
  await update(); await advance(1000);
  focus();
  for (const prompt of ["", "sounds good", "/match-skills deploy vercel", "Deploy Vercel\n\nSelected skill references (review their instructions if relevant):\n{}"]) {
    draft.prompt = prompt;
    await update(); await advance(1000);
  }
  expect(f.preview).not.toHaveBeenCalled();
  expect(pill()).toHaveLength(0);
});

it("ignores late results, serializes requests, and rejects a stale pill press", async () => {
  vi.useFakeTimers();
  const { render, draft, blur, openPanel } = await setup(true, "pill");
  const matching = await f.preview.getMockImplementation()!();
  let finish!: (result: typeof matching) => void;
  f.preview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await advance(750);
  draft.prompt = "Deploy Vercel staging";
  await act(async () => ui.update(render()));
  await advance(750);
  expect(f.preview).toHaveBeenCalledOnce();
  f.state.revision = "two";
  await act(async () => ui.update(render()));
  await act(async () => finish(matching));
  expect(pill()).toHaveLength(0);
  expect(f.preview).toHaveBeenCalledOnce();
  await advance(750);
  expect(f.preview).toHaveBeenLastCalledWith({ agentId: "chat", prompt: "deploy vercel staging", automatic: { revision: "two" } });
  const onPress = pill()[0].props.onPress;
  blur();
  await act(async () => onPress());
  expect(openPanel).not.toHaveBeenCalled();
  expect(draft.setPrompt).not.toHaveBeenCalled();
});

it("leaves no pill or retry after empty or failed previews and clears pending timers on unmount", async () => {
  vi.useFakeTimers();
  const { render, draft } = await setup(true, "pill");
  f.preview.mockRejectedValueOnce(new Error("unavailable"));
  await advance(750);
  expect(pill()).toHaveLength(0);
  await advance(2000);
  expect(f.preview).toHaveBeenCalledOnce();
  f.preview.mockResolvedValueOnce({ matches: [], note: "", truncated: false });
  draft.prompt = "Completely unrelated request";
  await act(async () => ui.update(render()));
  await advance(750);
  expect(pill()).toHaveLength(0);
  draft.prompt = "Different draft entirely";
  await act(async () => ui.update(render()));
  await act(async () => ui.update(<></>));
  await advance(750);
  expect(f.preview).toHaveBeenCalledTimes(2);
});
