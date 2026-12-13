import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import { afterEach, expect, it, vi } from "vitest";
import { createContextDiagnostics } from "../server/context-diagnostics";
import { contextDiagnostics } from "../shared/context-diagnostics";

function fixture() {
  const agent: Pick<PaseoAgent, "provider" | "model" | "lastUsage" | "archivedAt" | "runtimeInfo"> = {
    provider: "codex",
    model: "reported-model",
    lastUsage: { contextWindowUsedTokens: 50, contextWindowMaxTokens: 100 },
  };
  let threshold: number | null = 80;
  const refresh = vi.fn(async () => ({ agent }));
  const timeline = vi.fn(async (): Promise<{ entries: unknown[] }> => ({ entries: [] }));
  const api = { agents: { ref: vi.fn(() => ({ refresh, timeline: { refetch: timeline } })) } } as unknown as PaseoApi;
  const sampler = createContextDiagnostics(async () => threshold);
  return {
    agent, refresh, timeline, sampler, threshold: (value: number | null) => { threshold = value; },
    read: async (id = "a") => contextDiagnostics.output.parse(await sampler.read(api, id)),
  };
}

afterEach(() => vi.restoreAllMocks());

it.each(["codex", "claude", "other-provider"])("uses %s context counts and deduplicates warnings through repeated and missing readings", async provider => {
  const f = fixture();
  f.agent.provider = provider;
  expect(await f.read()).toMatchObject({ reading: { used: 50, maximum: 100, percent: 50, change: null }, warning: null });
  f.agent.lastUsage = { contextWindowUsedTokens: 81, contextWindowMaxTokens: 100, cachedInputTokens: 0 };
  const first = await f.read();
  expect(first).toMatchObject({ reading: { provider, change: 31, cachedInput: 0 }, warning: { threshold: 80 } });
  expect(await f.read()).toEqual(first);
  f.agent.lastUsage = { contextWindowMaxTokens: 100, inputTokens: 500, outputTokens: 100 };
  expect(await f.read()).toMatchObject({ reading: { used: null, percent: null, change: null, cachedInput: null }, warning: null });
  f.agent.lastUsage.contextWindowUsedTokens = 90;
  expect(await f.read()).toMatchObject({ reading: { change: null }, warning: first.warning });
  f.threshold(null);
  expect((await f.read()).warning).toBeNull();
  f.threshold(85);
  expect((await f.read()).warning).toEqual({ id: first.warning!.id, threshold: 85 });
  f.agent.lastUsage.contextWindowUsedTokens = 60;
  expect(await f.read()).toMatchObject({ reading: { change: -30, evidence: { compaction: null } }, warning: null });
  f.agent.lastUsage.contextWindowUsedTokens = 100;
  expect((await f.read()).warning?.id).not.toBe(first.warning?.id);
  expect(f.timeline).toHaveBeenCalledOnce();
});

it("keeps baselines per chat and resets comparisons when model, session or capacity change", async () => {
  const f = fixture();
  await f.read("first");
  f.agent.lastUsage!.contextWindowUsedTokens = 90;
  expect((await f.read("second")).reading?.change).toBeNull();
  const first = await f.read("first");
  expect(first.reading?.change).toBe(40);
  f.agent.model = "next-model";
  const different = await f.read("first");
  expect(different.reading?.change).toBeNull();
  expect(different.warning?.id).not.toBe(first.warning?.id);
  f.agent.lastUsage!.contextWindowMaxTokens = 120;
  f.agent.lastUsage!.contextWindowUsedTokens = 100;
  expect((await f.read("first")).reading?.change).toBeNull();
  f.agent.runtimeInfo = { provider: "codex", sessionId: "next-session" };
  f.agent.lastUsage!.contextWindowUsedTokens = 103;
  expect((await f.read("first")).reading?.change).toBeNull();
  f.agent.lastUsage = { contextWindowUsedTokens: 110, contextWindowMaxTokens: -1, cachedInputTokens: Infinity };
  expect(await f.read("first")).toMatchObject({ reading: { used: 110, maximum: null, percent: null, cachedInput: null }, warning: null });
  f.agent.lastUsage.contextWindowUsedTokens = 114;
  expect((await f.read("first")).reading?.change).toBe(4);
});

it("reads only bounded, deduplicated timeline metadata and requires a completed compaction marker", async () => {
  const f = fixture();
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  const timestamp = "2026-12-13T10:00:00Z";
  const skill = (callId: string) => ({
    provider: "claude",
    item: {
      type: "tool_call", name: "Skill", status: "completed", callId,
      get detail() { throw Error("Tool contents must not be read"); },
    },
  });
  f.timeline.mockResolvedValueOnce({ entries: [
    { item: { type: "user_message", get text() { throw Error("Message must not be read"); } } },
    { item: { type: "compaction", status: "loading" }, seqEnd: 4, timestamp },
    { item: { type: "compaction", status: "completed", trigger: "manual", preTokens: 99 }, seqEnd: 2, timestamp },
    { item: { type: "compaction", status: "completed", trigger: "auto", preTokens: 80 }, seqEnd: 3, timestamp },
    skill("one"), skill("two"), skill("one"),
    { ...skill("three"), provider: "codex" },
  ] });
  expect((await f.read()).reading?.evidence).toEqual({
    compaction: { timestamp, trigger: "auto", preTokens: 80 }, completedSkillCalls: 2,
  });
  expect(f.timeline).toHaveBeenCalledWith({ direction: "tail", projection: "projected", limit: 40 });
  await f.read();
  expect(f.timeline).toHaveBeenCalledOnce();
  clock.mockReturnValue(61_000);
  f.timeline.mockRejectedValueOnce(Error("Unavailable"));
  expect((await f.read()).reading?.evidence).toBeNull();
});

it("coalesces concurrent reads, expires inactive baselines and stops after cleanup", async () => {
  const f = fixture();
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  await Promise.all([f.read(), f.read()]);
  expect(f.refresh).toHaveBeenCalledOnce();
  clock.mockReturnValue(30 * 60_000 + 1_000);
  f.agent.lastUsage!.contextWindowUsedTokens = 92;
  expect((await f.read()).reading?.change).toBeNull();
  f.agent.archivedAt = "2026-12-13T10:00:00Z";
  expect(await f.read()).toEqual({ reading: null, warning: null });
  f.sampler.close();
  expect(await f.read()).toEqual({ reading: null, warning: null });
  expect(f.refresh).toHaveBeenCalledTimes(3);
});

it("reports counts from host instructions and recent skill lookups without returning content", async () => {
  const { createSkillFootprint } = await import("../server/context-footprint");
  const footprint = createSkillFootprint();
  const now = vi.spyOn(Date, "now").mockReturnValue(1);
  const line = "One private instruction that exceeds the length limit";
  const instructions = [line, "short", line, "short"].join("\n");
  const get = vi.fn(async () => ({ config: { appendSystemPrompt: instructions } }));
  const api = {
    config: { get },
    agents: { ref: () => ({
      refresh: async () => ({ agent: { provider: "pi", model: "demo" } }),
      timeline: { refetch: async () => ({ entries: [] }) },
    }) },
  } as unknown as PaseoApi;
  footprint.record("a", new Map([["private-skill", new Set(["one", "two"])]]), true);
  const sampler = createContextDiagnostics(async () => 80, footprint);
  const first = contextDiagnostics.output.parse(await sampler.read(api, "a"));
  expect(first.reading).toMatchObject({
    instructions: { characters: instructions.length, repeated: line.length },
    skills: { locations: 2, extra: 1, partial: true },
  });
  expect(JSON.stringify(first)).not.toMatch(/private|short|one|two/);
  await sampler.read(api, "a");
  expect(get).toHaveBeenCalledOnce();
  expect((await sampler.read(api, "b")).reading?.skills).toBeUndefined();
  now.mockReturnValue(61_000);
  expect((await sampler.read(api, "a")).reading?.skills).toBeUndefined();
  sampler.close();
});
