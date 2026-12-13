import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { CompletionCard, CompletionSettings, registerCompletionCard } from "../client/completion";
import { completionSettings, type Completion } from "../shared/completion";

const fixture = vi.hoisted(() => ({
  save: vi.fn(),
  load: vi.fn(),
  query: vi.fn(() => ({ data: { uri: "data:image/png;base64,AA==" }, isError: false })),
}));

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => fixture.load,
  useSettings: (contract: { id: string }) => ({
    status: "ready", revision: "rev", save: fixture.save, saving: false,
    values: contract.id === completionSettings.id ? { reports: "work", guidance: true } : { contextWarningPercent: 80 },
  }),
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: fixture.query }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  SettingsSection: "SettingsSection", SettingsCard: "SettingsCard", SettingsSelect: "SettingsSelect",
}));
vi.mock("react-native", () => ({ View: "View", Pressable: "Pressable", Text: "Text", Image: "Image" }));
vi.mock("../client/kit", () => ({ Chip: "Chip", Meta: "Meta", SPACE: {}, TYPE: {}, RADIUS: {} }));

const report: Completion = {
  summary: "Revised navigation", checks: { passed: 1, unknown: 0, failed: 0 },
  edits: 1, workers: { active: 0, failed: 0, finished: 1, canceled: 0 },
  incomplete: false, outcome: "completed", toolFailures: 0, openTasks: 1,
  visual: true, captures: [{ id: "b".repeat(64), label: "Wide", aspectRatio: 16 / 9 }],
  contextPercent: 85, watching: false, unavailable: 0, background: null,
};

it("binds the image to its host and agent, fits the available width and surfaces context pressure", async () => {
  let view!: ReactTestRenderer;
  const props = { item: { data: report }, host: { id: "local" }, agentId: "agent", theme: { colors: {} } };
  await act(async () => { view = create(<CompletionCard {...props as any} />); });
  try {
    const text = JSON.stringify(view.toJSON());
    expect(text).toContain("1 worker finished");
    expect(text).toContain("1 open task");
    expect(text).toContain("85.0");
    const query = (fixture.query.mock.calls[0] as unknown as [{ queryKey: string[]; queryFn(): void }])[0];
    expect(query.queryKey).toEqual(["work-recap", "local", "agent", report.captures[0].id]);
    query.queryFn();
    expect(fixture.load).toHaveBeenCalledWith({ agentId: "agent", id: report.captures[0].id });
    const button = view.root.findByProps({ accessibilityLabel: "Enlarge Wide" });
    expect(button.props["aria-expanded"]).toBe(false);
    await act(async () => {
      button.props.onLayout({ nativeEvent: { layout: { width: 324 } } });
      button.props.onPress();
    });
    expect(button.props["aria-expanded"]).toBe(true);
    expect(view.root.findByProps({ resizeMode: "contain" }).props.style.height).toBe(182);
  } finally {
    await act(async () => view.unmount());
  }
});

it("keeps report and guidance preferences independent and gracefully skips missing renderer support", async () => {
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<CompletionSettings />); });
  try {
    view.root.findByProps({ label: "Completion reports" }).props.onValueChange("visual");
    expect(fixture.save).toHaveBeenCalledWith({ reports: "visual", guidance: true }, "rev");
    view.root.findByProps({ label: "GitHub Actions" }).props.onValueChange("on");
    expect(fixture.save).toHaveBeenCalledWith({ reports: "work", guidance: true, ciFollowThrough: true }, "rev");
    view.root.findByProps({ label: "Agent guidance" }).props.onValueChange("off");
    expect(fixture.save).toHaveBeenCalledWith({ reports: "work", guidance: false }, "rev");
    expect(registerCompletionCard({} as never)).toBeUndefined();
    const removed = vi.fn();
    const dispose = registerCompletionCard({ addTimelineRenderer: () => removed } as never);
    dispose?.();
    dispose?.();
    expect(removed).toHaveBeenCalledOnce();
  } finally {
    await act(async () => view.unmount());
  }
});
