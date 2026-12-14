import { createHash } from "node:crypto";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginHookAgent, PluginServerContext, PluginTurnOutcome } from "@getpaseo/plugin/server";
import { completionCapture, completionKind, completionSchema, completionSettings, type Completion } from "../../shared/completion";
import { contextPercent } from "../../shared/agent-controls";
import { withDeadline } from "../memories/run";
import { createCiWatch } from "./ci";
import { ciHint } from "./github-ci";
import { CaptureIndex } from "./captures";
import { readRecentTurn } from "./read-turn";
import { inspectTurn, type TurnItem } from "./turn";

type Agent = Pick<PluginHookAgent, "id" | "provider" | "parentAgentId" | "cwd" | "workspaceId"> & { background?: boolean };
type Event = { agent: Agent; turnId: string | null };
type End = Event & { outcome: PluginTurnOutcome; timeline?: readonly TurnItem[] };
type WorkerStatus = "active" | "finished" | "failed" | "canceled";
type State = {
  event: Event;
  workers: Map<string, { turnId: string | null; status: WorkerStatus }>;
  overflow?: boolean;
  ended?: number;
  report?: Completion;
  published?: string;
  busy?: boolean;
  dirty?: boolean;
  retries?: number;
  timer?: ReturnType<typeof setTimeout>;
  api?: PaseoApi;
};
type Open = { agentId: string; purpose: string; background?: boolean; untrusted?: boolean; appendSystemPrompt?: string[] };
type OpenHost = { addHook?(name: "agent.open.before", fn: (event: { request: Open }) => Promise<Open | undefined>): () => void };
const guidance = [
  "For substantial work, track open checks and delegated tasks. Verify results before claiming success. Preserve user choices and permissions.",
  "Keep shell history small. Write long or reused scripts once in private task storage and invoke the file by path. Pass only changed arguments. In code mode, store the path rather than expanding a saved script or growing shell prefix on every call. Keep full logs there and return bounded summaries. Reuse job IDs and completion notifications. Avoid resubmitting scripts, replaying logs or polling unchanged state. Re-run checks only when inputs change or a failure needs verification.",
  "While CI is pending, continue independent work and recheck the target commit. Fix failures in scope. If CI is unavailable, run local equivalents and report the gap. Never bypass required checks or reviews.",
  "End with changes, checks and outstanding work. For visible UI changes, include current labelled screenshots. Save redacted PNG/JPEG files (≤512 KiB) under $PASEO_THREAD_STORAGE/reviews/ when available. Link as ![Phone](reviews/unique-name.png). Include desktop for responsive work. Explain missing evidence.",
].join(" ");

export function guideSession(request: Open, ci = false) {
  if (request.purpose !== "interactive" || request.background || request.untrusted || !request.agentId) return;
  const existing = request.appendSystemPrompt ?? [];
  if (existing.some(value => value.startsWith(guidance))) return;
  return { ...request, appendSystemPrompt: [...existing, ci ? guidance + " " + ciHint : guidance] };
}

// Both SDK generations deliver these lifecycle events via server.on. In 0.20
// the turn no longer arrives inline. Do not guess by time or latest message.
async function readTurn(api: PaseoApi, end: End) {
  if (Array.isArray(end.timeline) && end.timeline.length) return { items: end.timeline, partial: false };
  if (!end.turnId) return null;
  return withDeadline(readRecentTurn(api.agents.ref(end.agent.id).timeline, end.agent.id, end.turnId), "the finished turn", 5000);
}

const maxWatch = 30 * 60_000;
const settle = 1500;
export function registerCompletion(server: PluginServerContext, index = new CaptureIndex()) {
  const settings = server.registerSettings(completionSettings);
  const roots = new Map<string, State>();
  const owners = new Map<string, State>();
  const finished = new Map<string, string>();
  let disposed = false;
  const current = (s: State) => !disposed && roots.get(s.event.agent.id) === s;
  function forget(s: State) {
    clearTimeout(s.timer);
    if (roots.get(s.event.agent.id) === s) roots.delete(s.event.agent.id);
    for (const child of s.workers.keys()) if (owners.get(child) === s) owners.delete(child);
  }
  function remember(s: State) {
    if (!current(s)) return;
    const { agent, turnId } = s.event;
    if (turnId) {
      finished.set(agent.id, turnId);
      if (finished.size > 512) finished.delete(finished.keys().next().value!);
    }
    forget(s);
  }
  async function prefs() {
    const result = await settings?.read();
    return result?.status === "ready" ? result.values : undefined;
  }
  const ci = createCiWatch(async () => !!(await prefs())?.ciFollowThrough);
  const unsubscribe = settings?.subscribe?.(state => {
    if (state.status === "ready" && !state.values.ciFollowThrough) ci.disable();
  });
  const removeGuide = (server as OpenHost).addHook?.("agent.open.before", async ({ request }) => {
    const options = await prefs().catch(() => undefined);
    if (options?.guidance && !disposed) return guideSession(request, options.ciFollowThrough);
  });
  server.handle(completionCapture, ({ agentId, id }) => index.read(agentId, id));
  function schedule(s: State, ms = settle) {
    if (!current(s) || !s.report) return;
    if (s.busy) { s.dirty = true; return; }
    clearTimeout(s.timer);
    s.timer = setTimeout(() => { void reconcile(s); }, ms);
  }
  async function reconcile(s: State) {
    if (!current(s) || !s.api || !s.report || !s.ended) return;
    s.busy = true;
    let delay: number | undefined;
    try {
      const { agent, turnId } = s.event;
      const mode = (await prefs())?.reports;
      if (!current(s)) return;
      if (!mode || mode === "off" || (mode === "visual" && !s.report.visual)) return remember(s);
      const ref = s.api.agents.ref(agent.id);
      const live = (await withDeadline(ref.refresh(), "the chat status", 5000))?.agent as {
        id: string; archivedAt?: string; parentAgentId?: string; workspaceId?: string;
        lastUsage?: { contextWindowUsedTokens?: number; contextWindowMaxTokens?: number };
        status: string; activeTurn?: { turnId: string }; backgroundWork?: { runningCount?: number; count: number };
      } | undefined;
      if (!current(s)) return;
      if (!live || live.id !== agent.id || live.archivedAt || live.parentAgentId ||
          live.workspaceId && live.workspaceId !== agent.workspaceId || live.activeTurn && live.activeTurn.turnId !== turnId)
        return remember(s);
      if (live.activeTurn || live.status === "running" || live.status === "initializing") {
        if (Date.now() - s.ended < maxWatch) delay = 5000;
        else remember(s);
        return;
      }
      const workers = { active: 0, finished: 0, failed: 0, canceled: 0 };
      for (const { status } of s.workers.values()) workers[status]++;
      const background = live.backgroundWork?.runningCount ?? live.backgroundWork?.count ?? null;
      const pending = workers.active > 0 || !!background;
      const watching = pending && Date.now() - s.ended < maxWatch;
      const percent = contextPercent(live.lastUsage?.contextWindowUsedTokens, live.lastUsage?.contextWindowMaxTokens);
      const data = completionSchema.parse({ ...s.report, workers, background, watching,
        contextPercent: percent ?? undefined,
        incomplete: s.report.incomplete || !!s.overflow || (pending && !watching) });
      const key = JSON.stringify(data);
      if (s.published !== key) {
        const id = createHash("sha256").update(JSON.stringify([agent.id, turnId])).digest("hex");
        await withDeadline(ref.timeline.append({ type: "plugin", id: "recap-" + id, kind: completionKind,
          version: 1, data }), "the completion card", 5000);
        s.published = key;
      }
      s.retries = 0;
      if (watching) delay = 15000;
      else if (!s.dirty) remember(s);
    } catch {
      // The stable row ID makes an uncertain delivery safe to reconcile.
      s.retries = (s.retries ?? 0) + 1;
      if (s.retries <= 2) delay = 2500;
      else remember(s);
    } finally {
      s.busy = false;
      if (s.dirty) { s.dirty = false; schedule(s); }
      else if (delay !== undefined) schedule(s, delay);
    }
  }

  function worker({ agent, turnId }: Event, state: WorkerStatus) {
    if (!agent.parentAgentId) return;
    const owner = roots.get(agent.parentAgentId) ?? owners.get(agent.parentAgentId);
    if (!owner || !current(owner)) return;
    // A child already running before this parent turn is unrelated to it.
    const previous = owner.workers.get(agent.id);
    if (previous && state !== "active" && previous.turnId && previous.turnId !== turnId) return;
    if (previous && state === "active" && (turnId === previous.turnId || owner.ended)) return;
    if (!previous) {
      if (state !== "active" || owner.ended) return;
      if (owner.workers.size >= 64) { owner.overflow = true; return; }
      owners.set(agent.id, owner);
    }
    owner.workers.set(agent.id, { turnId, status: state });
    schedule(owner);
  }

  function start(event: Event) {
    const { agent, turnId } = event;
    if (disposed || agent.background) return;
    if (agent.parentAgentId) return worker(event, "active");
    const previous = roots.get(agent.id);
    if (previous && turnId && previous.event.turnId === turnId) return previous;
    if (previous) forget(previous);
    if (roots.size >= 128) forget(roots.values().next().value!);
    const state: State = { event: { agent, turnId }, workers: new Map() };
    roots.set(agent.id, state);
    return state;
  }

  async function end(event: End, api: PaseoApi) {
    const { agent, outcome, turnId } = event;
    if (disposed || agent.background) return;
    if (agent.parentAgentId) return worker(event, outcome.kind === "completed" ? "finished" : outcome.kind);
    if (!turnId || finished.get(agent.id) === turnId) return;
    const s = roots.get(agent.id) ?? start(event);
    if (!s || s.ended || (s.event.turnId && s.event.turnId !== turnId)) return;
    s.event.turnId = turnId;
    s.ended = Date.now();
    s.api = api;
    try {
      const options = await prefs();
      if (!current(s)) return;
      if (!options || (options.reports === "off" && !options.ciFollowThrough)) return remember(s);
      const mode = options.reports;
      const sample = await readTurn(api, event);
      if (!current(s)) return;
      if (!sample?.items.length) return remember(s);
      const rows = sample.items;
      if (!sample.partial && options.ciFollowThrough && outcome.kind === "completed") {
        void ci.observe(api, agent, turnId, rows).catch(() => { /* No verified GitHub checkout. */ });
      }
      if (mode === "off") return remember(s);
      const { work, images, ...details } = inspectTurn(rows);
      details.incomplete ||= sample.partial;
      if ((mode === "visual" && !details.visual) ||
          (!work && !s.workers.size && outcome.kind === "completed")) return remember(s);
      const captures: Completion["captures"] = [];
      for (const image of images) {
        if (!current(s)) return;
        try { captures.push(await index.record(agent.id, agent.cwd, image)); }
        catch { details.unavailable++; }
      }
      if (!current(s)) return;
      s.report = { ...details, captures, outcome: outcome.kind, background: null, watching: false,
        workers: { active: 0, finished: 0, failed: 0, canceled: 0 } };
      schedule(s);
    } catch { remember(s); }
  }

  function retire(id: string) {
    ci.cancel(id);
    const active = roots.get(id);
    if (active) forget(active);
    const owner = owners.get(id);
    const worker = owner?.workers.get(id);
    if (owner && worker?.status === "active") {
      worker.status = "canceled";
      schedule(owner);
    }
    index.clear(id);
  }
  const remove = [
    server.on("agent.turn_started", (event, ctx) => {
      ci.bind(ctx?.paseo);
      ci.cancel(event.agent.id);
      start(event);
    }),
    server.on("agent.turn_ended", (event, { paseo }) => {
      ci.bind(paseo);
      return end(event as unknown as End, paseo);
    }),
    server.on("agent.archived", ({ agent }, ctx) => { ci.bind(ctx?.paseo); retire(agent.id); }),
    server.on("agent.closed", ({ agent }, ctx) => { ci.bind(ctx?.paseo); retire(agent.id); }),
  ];
  return Object.assign(() => {
    if (disposed) return;
    disposed = true;
    for (const s of roots.values()) forget(s);
    index.clear();
    finished.clear();
    ci.dispose();
    unsubscribe?.();
    removeGuide?.();
    remove.forEach(off => off());
  }, { bindCi: ci.bind });
}
