import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { fakePaseo, makeSandbox } from "./helpers";
import { skillMd, writeSkill } from "./skills-helpers";

const sb = await makeSandbox();
afterAll(() => sb.cleanup());
const { handleSkillsInventory, handleSkillsAgent, handleSkillsWorkspace } = await import("../../server/memories/skill-handlers");
const { skillsInventory, skillsAgent, skillsWorkspace } = await import("../../shared/memories/skill-contracts");
const ctx = { paseo: fakePaseo(sb).api };
const workspaceId = "ws-app";
const names = Array.from({ length: 13 }, (_, i) => "example-" + i);
const description = "d".repeat(120);
const directory = join(sb.claude, "skills");
const total = (list: string[], length: number) => list.reduce((n, name) => n + name.length + 4 + length, 0);
for (let i = 0; i < 7; i++) {
  for (const name of names) writeSkill(join(directory, "synced", "bucket-" + i, name), skillMd(name, description, "b".repeat(5000)));
}
writeSkill(join(sb.slot.claude, "skills/synced/other/example-0"), skillMd("example-0", "Other account"));
writeSkill(join(sb.app, ".claude/skills/project"), skillMd("project", "Local"));

async function inventory(settings: Record<string, unknown> = {}) {
  writeFileSync(join(sb.claude, "settings.json"), JSON.stringify({ model: "haiku", ...settings }));
  const data = skillsInventory.output.parse(await handleSkillsInventory({ refresh: true }, ctx));
  const cost = data.costs.find(c => c.accountId === "claude:" + sb.claude)!;
  return { data, cost };
}

test("91 synced locations contribute only 13 listings per account, including both panels", async () => {
  const { data, cost } = await inventory();
  assert.equal(data.skills.filter(s => s.provenance === "claude-ai").length, 92);
  assert.equal(data.costs.find(c => c.accountId === "claude:" + sb.slot.claude)?.skills, 1);
  assert.equal(cost.skills, 13);
  assert.equal(cost.chars, total(names, 120));
  assert.equal(cost.overBudget, false);
  assert.equal(data.findings.some(f => f.kind === "over-budget"), false);
  const workspace = skillsWorkspace.output.parse(await handleSkillsWorkspace({ workspaceId }, ctx));
  const agent = skillsAgent.output.parse(await handleSkillsAgent({ workspaceId, providerId: "claude" }, ctx));
  for (const panel of [workspace.agents.find(a => a.agent === "claude")!, agent]) {
    assert.equal(panel.cost?.skills, 14);
    assert.equal(panel.cost.chars, cost.chars + total(["project"], 5));
  }
});

test("per-account overrides and whole descriptions shape the estimate while all names survive", async () => {
  const { cost } = await inventory({ skillOverrides: { "example-1": "off", "example-2": "name-only" }, skillListingBudgetFraction: 0.0005 });
  const nameChars = total(names.filter(n => n !== "example-1"), 0);
  assert.equal(cost.skills, 12);
  assert.equal(cost.budgetChars, 400);
  assert.equal(cost.chars, nameChars + 120 * Math.floor((400 - nameChars) / 120));
  assert.equal(cost.tokens, Math.ceil(cost.chars / 4));
  assert.equal(cost.overBudget, true);
  assert.equal(cost.fullChars, nameChars + 11 * 120);
  const { cost: narrow } = await inventory({ env: { SLASH_COMMAND_TOOL_CHAR_BUDGET: "10" } });
  assert.equal(narrow.chars, total(names, 0));
  const { cost: unknown } = await inventory({ model: "unrecognized", skillListingMaxDescChars: 50 });
  assert.equal(unknown.chars, total(names, 50));
  assert.equal(unknown.overBudget, false);
  assert.equal(unknown.budgetKnown, false);
});

test("synced, user and project skills keep separate identities and private bodies stay out", async ({ onTestFinished }) => {
  onTestFinished(() => {
    for (const path of [join(directory, "example-0"), join(directory, "synced/extra"), join(sb.app, ".claude/skills/example-1")]) {
      rmSync(path, { recursive: true, force: true });
    }
  });
  writeSkill(join(directory, "example-0"), skillMd("example-0", "My own"));
  writeSkill(join(directory, "synced/extra/example-0"), skillMd("example-0", "Older version"));
  writeSkill(join(directory, "synced/extra/manual"), skillMd("manual", "Must opt in", "", "disable-model-invocation: true\n"));
  writeSkill(join(sb.app, ".claude/skills/example-1"), skillMd("example-1", "In project"));
  const { cost } = await inventory();
  assert.equal(cost.skills, 14);
  assert.equal(cost.chars, total(names, 120) + total(["example-0"], 6));
  const agent = await handleSkillsAgent({ workspaceId, providerId: "claude" }, ctx);
  assert.equal(agent.cost?.skills, 16);
});

test("labels separate an observed list from trimmed, unknown and empty estimates", async () => {
  const { listingLine } = await import("../../shared/memories/skills-plain");
  const { cost } = await inventory({ env: { SLASH_COMMAND_TOOL_CHAR_BUDGET: "100" } });
  const observed = listingLine(cost, { skills: 1, chars: 109, at: Date.now() }, false);
  assert.match(observed, /Last recorded Claude list · 1 skill · 109 characters/);
  assert.doesNotMatch(observed, /estimated|tokens/i);
  assert.match(listingLine(cost, undefined, false), /Estimated from installed skills.*tokens.*descriptions may be omitted/);
  const unknown = { ...cost, skills: 0, chars: 0, tokens: 0, overBudget: false, budgetKnown: false };
  assert.match(listingLine(unknown, undefined, true), /0 skills.*0 words.*limit unknown/);
});
