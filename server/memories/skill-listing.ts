import type { ListingCost } from "../../shared/memories/skill-contracts";
import { claudeBudgetChars, claudeListingChars, tokensForChars, type ClaudeListing } from "../../shared/memories/skill-md";
import type { AccountWindow } from "./skill-models";
import type { InternalSkill } from "./skills";

export function hasNativeRoot(skill: InternalSkill, provider: "claude" | "codex", accountId?: string): boolean {
  return skill.roots.some(root => root.kind !== "tools-library" && root.agents.includes(provider)
    && (!accountId || !root.accountId || root.accountId === accountId));
}

export function claudeState(skill: InternalSkill, window?: AccountWindow): ClaudeListing {
  const overrides = window?.overrides;
  const qualified = skill.provenance === "claude-ai" ? overrides?.["anthropic-skills:" + skill.name] : undefined;
  const value = skill.homeRoot?.kind === "claude-plugin" ? undefined : qualified ?? overrides?.[skill.name];
  if (value === "off" || value === "user-invocable-only") return value;
  if (skill.header.disableModelInvocation) return "model-off";
  return value === "name-only" ? value : "on";
}

/**
 * Keep physical rows for managing installations. Only Claude's synced namespace
 * repeats across login folders. A local skill with the same short name is a
 * separate command. If synced revisions differ, use the longer enabled listing
 * as a conservative estimate without guessing which login is active.
 */
export function claudeCost(accountId: string, label: string, skills: InternalSkill[], window?: AccountWindow): ListingCost {
  const entries = new Map<string, { chars: number; description: number; uses: number }>();
  for (const skill of skills) {
    if (!hasNativeRoot(skill, "claude", accountId)) continue;
    const chars = claudeListingChars(skill.name, skill.header, claudeState(skill, window), window?.maxDescription);
    if (!chars) continue;
    const key = skill.provenance === "claude-ai" ? "sync:" + skill.name : skill.id;
    if ((entries.get(key)?.chars ?? 0) >= chars) continue;
    const nameOnly = claudeListingChars(skill.name, skill.header, "name-only");
    entries.set(key, { chars, description: chars - nameOnly, uses: skill.usage?.total ?? 0 });
  }
  const rows = [...entries.values()];
  const fullChars = rows.reduce((sum, row) => sum + row.chars, 0);
  const budgetChars = window?.fixedBudget ?? (window?.contextTokens ? claudeBudgetChars(window.contextTokens, window.fraction) : 0);
  const overBudget = budgetChars > 0 && fullChars > budgetChars;
  let chars = fullChars;
  if (overBudget) {
    // Claude keeps every name. Recent use is a proxy for its internal ranking.
    for (const row of rows.sort((a, b) => a.uses - b.uses)) {
      if (chars <= budgetChars) break;
      chars -= row.description;
    }
  }
  const note = !budgetChars ? "Estimated full listing. Claude’s description budget is unknown."
    : overBudget ? "Estimated after dropping whole descriptions. Claude retains skill names."
    : "Estimated names and descriptions. Skill bodies load on use.";
  return {
    agent: "claude", accountId, label, skills: rows.length, chars, tokens: tokensForChars(chars),
    fullChars, budgetChars, budgetKnown: budgetChars > 0, overBudget, note,
    ...(window?.model && window.contextTokens ? { model: window.model } : {}),
  };
}

export function codexCost(accountId: string, label: string, count: number, chars: number): ListingCost {
  return {
    agent: "codex", accountId, label, skills: count, chars, tokens: tokensForChars(chars),
    budgetChars: 0, budgetKnown: false, overBudget: false,
    note: "Codex keeps 2% of its model's window for its skill list. Projects can add their own skills.",
  };
}
