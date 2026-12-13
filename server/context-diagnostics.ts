import { instructionFootprint, type SkillFootprint } from "./context-footprint";
import { randomUUID } from "node:crypto";
import type { PaseoAgent, PaseoAgentHandle, PaseoApi } from "@getpaseo/client";
import type { ContextDiagnostics, ContextEvidence } from "../shared/context-diagnostics";
import { contextPercent } from "../shared/agent-controls";

const MAX_AGENTS = 64;
const IDLE_RESET_MS = 30 * 60_000;
const EVIDENCE_INTERVAL_MS = 60_000;
const EVIDENCE_LIMIT = 40;
const unavailable: ContextDiagnostics = { reading: null, warning: null };

type Sample = Omit<NonNullable<ContextDiagnostics["reading"]>, "evidence"> & { session: string | null };
type Observation = {
  sampledAt: number;
  sample?: Sample;
  warningId?: string;
  instructions?: Awaited<ReturnType<typeof instructionFootprint>>;
  evidence?: { checkedAt: number; value: ContextEvidence | null };
  pending?: Promise<ContextDiagnostics>;
};

function tokenCount(value: number | undefined, minimum = 0): number | null {
  return value !== undefined && Number.isSafeInteger(value) && value >= minimum ? value : null;
}

function sampleContext(agent: PaseoAgent, previous?: Sample): Sample {
  const provider = agent.provider;
  const model = agent.runtimeInfo?.model ?? agent.model ?? null;
  const session = agent.runtimeInfo?.sessionId ?? agent.persistence?.sessionId ?? null;
  const used = tokenCount(agent.lastUsage?.contextWindowUsedTokens);
  const maximum = tokenCount(agent.lastUsage?.contextWindowMaxTokens, 1);
  const cachedInput = tokenCount(agent.lastUsage?.cachedInputTokens);
  const percent = contextPercent(used ?? undefined, maximum ?? undefined);
  let change: number | null = null;
  if (previous && model && previous.model === model && previous.provider === provider
      && previous.session === session && previous.maximum === maximum && previous.used !== null && used !== null) {
    change = previous.used === used ? previous.change : used - previous.used;
  }
  return { provider, model, session, used, maximum, percent, change, cachedInput };
}

async function readEvidence(ref: PaseoAgentHandle): Promise<ContextEvidence | null> {
  try {
    const page = await ref.timeline.refetch({ direction: "tail", projection: "projected", limit: EVIDENCE_LIMIT });
    if (page.error) return null;
    let latest: { seq: number; marker: NonNullable<ContextEvidence["compaction"]> } | undefined;
    const skillCalls = new Set<string>();
    // Only inspect event tags and scalar metadata. Ignore text, tool arguments and results.
    for (const { item, provider, timestamp, seqEnd } of page.entries.slice(-EVIDENCE_LIMIT)) {
      if (item.type === "compaction" && item.status === "completed" && (!latest || seqEnd > latest.seq)) {
        latest = {
          seq: seqEnd,
          marker: {
            timestamp: Number.isFinite(Date.parse(timestamp)) ? timestamp : null,
            trigger: item.trigger === "auto" || item.trigger === "manual" ? item.trigger : null,
            preTokens: tokenCount(item.preTokens),
          },
        };
      }
      if (provider === "claude" && item.type === "tool_call" && item.name === "Skill" && item.status === "completed" && item.callId) {
        skillCalls.add(item.callId);
      }
    }
    return { compaction: latest?.marker ?? null, completedSkillCalls: skillCalls.size || null };
  } catch {
    return null;
  }
}

/** One sampler per host contribution. Concurrent panel reads share one SDK observation. */
export function createContextDiagnostics(readThreshold: () => Promise<number | null>, skills?: SkillFootprint) {
  const observations = new Map<string, Observation>();
  let closed = false;

  async function observe(paseo: PaseoApi, agentId: string, state: Observation): Promise<ContextDiagnostics> {
    const ref = paseo.agents.ref(agentId);
    const snapshot = await ref.refresh();
    if (closed) return unavailable;
    const agent = snapshot?.agent;
    if (!agent || agent.archivedAt) {
      observations.delete(agentId);
      return unavailable;
    }
    const { session, ...reading } = sampleContext(agent, state.sample);
    const previous = state.sample;
    if (previous && (previous.provider !== reading.provider || previous.model !== reading.model || previous.session !== session)) {
      state.warningId = undefined;
      state.evidence = undefined;
    }
    state.sample = { ...reading, session };
    const now = Date.now();
    if (!state.evidence || now - state.evidence.checkedAt >= EVIDENCE_INTERVAL_MS) {
      const [value, instructions] = await Promise.all([readEvidence(ref), instructionFootprint(paseo)]);
      state.evidence = { checkedAt: now, value };
      state.instructions = instructions;
    }
    const threshold = await readThreshold().catch(() => null);
    if (closed) return unavailable;
    let warning: ContextDiagnostics["warning"] = null;
    if (threshold !== null && reading.percent !== null) {
      if (reading.percent >= threshold) {
        state.warningId ??= randomUUID();
        warning = { id: state.warningId, threshold };
      } else {
        state.warningId = undefined;
      }
    }
    return { reading: { ...reading, evidence: state.evidence.value, instructions: state.instructions, skills: skills?.read(agentId) }, warning };
  }

  return {
    read(paseo: PaseoApi, agentId: string): Promise<ContextDiagnostics> {
      if (closed) return Promise.resolve(unavailable);
      const now = Date.now();
      let state = observations.get(agentId);
      if (state?.pending) return state.pending;
      if (!state || now - state.sampledAt >= IDLE_RESET_MS) state = { sampledAt: now };
      if (!observations.has(agentId) && observations.size >= MAX_AGENTS) {
        const oldestIdle = [...observations].find(([, entry]) => !entry.pending);
        if (!oldestIdle) return Promise.resolve(unavailable);
        observations.delete(oldestIdle[0]);
      }
      observations.delete(agentId);
      observations.set(agentId, state);
      state.sampledAt = now;
      const current = state;
      current.pending = observe(paseo, agentId, current).catch(() => {
        // Keep the warning episode through missing data, but resume comparisons from a fresh count.
        if (current.sample) current.sample = { ...current.sample, used: null, change: null };
        return unavailable;
      }).finally(() => { current.pending = undefined; });
      return current.pending;
    },
    close() {
      closed = true;
      observations.clear();
    },
  };
}
