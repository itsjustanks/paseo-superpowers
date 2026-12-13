import { join } from "node:path";
import { launchValue } from "../../shared/memories/agents";
import { claudeContextTokens } from "../../shared/memories/skill-md";
import type { Accounts } from "./accounts";
import type { Paseo } from "./daemon";
import { truthyEnv } from "./env";
import type { Probe } from "./files";
import { withDeadline } from "./run";

/**
 * Which context window each Claude account's agents actually run with, so a
 * skill list is only called "over budget" against the window in use (the
 * calm rule: no alarm on a guess). From, in order: the models of the Claude
 * agents Paseo has now (the smallest window wins: those are the agents that
 * get cut first), else the account's own default (`model` in its
 * settings.json, or ANTHROPIC_MODEL in the provider's env). Unknown stays
 * unknown.
 */

export type AccountWindow = {
  contextTokens: number | null;
  model?: string;
  from: "agents" | "settings" | "unknown";
  disable1m?: boolean;
  fixedBudget?: number;
  fraction?: number;
  maxDescription?: number;
  overrides?: Record<string, string>;
};

const CACHE_MS = 30_000;
let cached: { at: number; agents: Array<{ provider: string; model: string | null }> } | null = null;

type AgentEntry = { agent?: { provider?: unknown; model?: unknown; archivedAt?: unknown } };

/** Paseo's current agents' providers and models; empty when there is no daemon or it doesn't answer. One read per 30 s. */
async function paseoAgents(paseo: Paseo | null): Promise<Array<{ provider: string; model: string | null }>> {
  if (!paseo) return [];
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.agents;
  const api = (paseo as unknown as { agents?: { list?: () => Promise<{ entries?: AgentEntry[] }> } }).agents;
  if (!api?.list) return [];
  try {
    const result = await withDeadline(api.list(), "its agent list", 5_000);
    const agents = (result.entries ?? [])
      .map((entry) => entry.agent)
      .filter((agent): agent is NonNullable<AgentEntry["agent"]> => Boolean(agent) && !agent!.archivedAt && typeof agent!.provider === "string")
      .map((agent) => ({ provider: agent.provider as string, model: typeof agent.model === "string" && agent.model ? agent.model : null }));
    cached = { at: Date.now(), agents };
    return agents;
  } catch {
    return [];
  }
}

/** For tests. */
export function forgetAgentModels(): void {
  cached = null;
}

/** Only retain the fields used to estimate the listing, never the full settings or env. */
async function listingSettings(probe: Probe, dir: string) {
  const text = await probe.text(join(dir, "settings.json"));
  if (!text) return {};
  try {
    const raw = JSON.parse(text);
    const cap = raw.skillListingMaxDescChars;
    const fraction = raw.skillListingBudgetFraction;
    const overrides = raw.skillOverrides;
    return {
      model: typeof raw.model === "string" ? raw.model.trim() || undefined : undefined,
      fixedBudget: positiveInteger(raw.env?.SLASH_COMMAND_TOOL_CHAR_BUDGET),
      fraction: typeof fraction === "number" && fraction > 0 && fraction <= 1 ? fraction : undefined,
      maxDescription: Number.isSafeInteger(cap) && cap > 0 ? cap : undefined,
      overrides: overrides && typeof overrides === "object" && !Array.isArray(overrides)
        ? Object.fromEntries(Object.entries(overrides).filter(([, value]) => typeof value === "string")) as Record<string, string>
        : undefined,
    };
  } catch {
    return {};
  }
}

function positiveInteger(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export async function claudeWindows(paseo: Paseo | null, accounts: Accounts, probe: Probe): Promise<Map<string, AccountWindow>> {
  const out = new Map<string, AccountWindow>();
  const agents = await paseoAgents(paseo);
  for (const account of accounts.accounts) {
    if (account.agent !== "claude" || !account.exists) continue;
    const providers = Object.entries(accounts.byProvider).filter(([, entry]) => entry.accountId === account.id);
    const disable1m = providers.some(([, entry]) => truthyEnv(launchValue("CLAUDE_CODE_DISABLE_1M_CONTEXT", entry.env))) || truthyEnv(process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT);
    const { model, ...settings } = await listingSettings(probe, account.dir);
    const budgets = providers.map(([, entry]) => positiveInteger(launchValue("SLASH_COMMAND_TOOL_CHAR_BUDGET", entry.env))).filter((n): n is number => n !== undefined);
    const fixedBudget = budgets.length ? Math.min(...budgets) : positiveInteger(process.env.SLASH_COMMAND_TOOL_CHAR_BUDGET) ?? settings.fixedBudget;
    const options = { ...settings, disable1m, fixedBudget };
    const fallback = model ?? providers.map(([, entry]) => launchValue("ANTHROPIC_MODEL", entry.env)).find(Boolean) ?? null;
    const running = agents.filter((agent) => providers.some(([id]) => id === agent.provider));
    const windows = running.map((agent) => ({ model: agent.model ?? fallback, tokens: claudeContextTokens(agent.model ?? fallback, disable1m) }));
    if (windows.length && windows.every((entry) => entry.tokens !== null)) {
      const smallest = windows.reduce((a, b) => (b.tokens! < a.tokens! ? b : a));
      out.set(account.id, { ...options, contextTokens: smallest.tokens, ...(smallest.model ? { model: smallest.model } : {}), from: "agents" });
      continue;
    }
    const tokens = windows.length ? null : claudeContextTokens(fallback, disable1m);
    out.set(account.id, tokens ? { ...options, contextTokens: tokens, ...(fallback ? { model: fallback } : {}), from: "settings" } : { ...options, contextTokens: null, from: "unknown" });
  }
  return out;
}

/** One agent's window, from its own model (else its account's), for the agent panel. */
export function agentWindow(model: string | null | undefined, account: AccountWindow | undefined, reportedTokens?: number): AccountWindow {
  if (reportedTokens) return { ...account, contextTokens: reportedTokens, model: model ?? undefined, from: "agents" };
  if (!model) return account ?? { contextTokens: null, from: "unknown" };
  const tokens = claudeContextTokens(model, account?.disable1m);
  return { ...account, contextTokens: tokens, model, from: "agents" };
}
