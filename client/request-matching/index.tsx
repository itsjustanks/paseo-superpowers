import { useEffect, useState } from "react";
import type { PluginClientContext, PluginAgentPanelProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { ScrollView, View } from "react-native";
import { Button, Meta, Note, SPACE } from "../kit";
import { matchingSettings, previewMatches } from "../../shared/request-matching";
import { applyMatches, focusedDraft, type Access } from "./composer";
import { registerSuggestionPill, type Capture, type PreviewResult, type SuggestedReview, type SuggestionClient, type SuggestionProps } from "./suggestions";

export function SkillMatchingSettings({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const settings = useSettings(matchingSettings);
  if (settings.status !== "ready") return <Note theme={theme}>{settings.status === "loading" ? "Loading matching settings…" : settings.error}</Note>;
  const save = (patch: Partial<typeof settings.values>) => { void settings.save({ ...settings.values, ...patch }, settings.revision); };
  return <SettingsSection title="Skill matching" info="Find relevant skills using local metadata. Review and select references before adding them to a draft.">
    <SettingsCard>
      <SettingsSelect label="Matching" value={settings.values.enabled ? "on" : "off"} options={[{ value: "off", label: "Off" }, { value: "on", label: "On" }]} disabled={settings.saving} onValueChange={v => save({ enabled: v === "on" })} />
      <SettingsSelect label="Automatic draft suggestions" value={settings.values.enabled && settings.values.automaticSuggestions !== false ? "on" : "off"} options={[{ value: "off", label: "Off" }, { value: "on", label: "On" }]} disabled={settings.saving || !settings.values.enabled} onValueChange={v => save({ automaticSuggestions: v === "on" })} />
      <SettingsSelect label="Maximum matches" value={String(settings.values.maxMatches)} options={Array.from({ length: 8 }, (_, i) => i + 1).map(n => ({ value: String(n), label: String(n) }))} disabled={settings.saving} onValueChange={v => save({ maxMatches: Number(v) })} />
      <SettingsSelect label="Maximum added bytes" value={String(settings.values.maxBytes)} options={[256, 512, 1024, 2048, 4096, 8192].map(n => ({ value: String(n), label: String(n) }))} disabled={settings.saving} onValueChange={v => save({ maxBytes: Number(v) })} />
    </SettingsCard>
    <Meta theme={theme}>Use the skills pill to review suggestions after you pause typing. For a manual preview, open “Match skills for this draft” in the Command Center or use /match-skills followed by your request.</Meta>
    <Meta theme={theme}>Matching checks private Tools imports and loaded Claude or Codex skill headers. It adds only the file references you choose. Your draft stays unsent.</Meta>
    {settings.saveError && <Note theme={theme} tone="warning">{settings.saveError}</Note>}
  </SettingsSection>;
}

function MatchingPanel({ access, seed: initialSeed, review, onReviewOpened, ...props }: PluginAgentPanelProps & {
  access?: Access;
  seed?: string;
  review?: SuggestedReview;
  onReviewOpened(): void;
  onSeedUsed(): void;
}) {
  const settings = useSettings(matchingSettings);
  const preview = useRpc(previewMatches);
  const [seed, setSeed] = useState(initialSeed);
  const [result, setResult] = useState<PreviewResult | null>(review?.result ?? null);
  const [capture, setCapture] = useState<Capture | null>(review?.capture ?? null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(onReviewOpened, [onReviewOpened]);
  async function match(refresh: boolean) {
    if (!access || busy || settings.status !== "ready") return;
    const mine = focusedDraft(access, props.agentId);
    if (!mine) { setMessage("Focus this chat’s composer before previewing."); return; }
    const baseline = mine.prompt;
    const prompt = baseline || seed || "";
    if (!prompt.trim()) { setMessage("Write a request in this chat’s composer, then preview."); return; }
    setBusy(true); setResult(null); setCapture(null); setMessage("");
    try {
      const found = await preview({ agentId: props.agentId, prompt, refresh });
      props.onSeedUsed();
      setResult(found); setSelected(new Set(found.matches.map(s => s.path)));
      setCapture({ baseline, prompt, revision: settings.revision });
    } catch (error) { setMessage(error instanceof Error ? error.message : "Matching failed."); }
    finally { setBusy(false); }
  }
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: SPACE.md, gap: SPACE.row }}>
    <SkillMatchingSettings theme={props.theme} />
    {!access ? <Note theme={props.theme}>This client has no scoped composer API. Use the native skill picker; no draft will be changed.</Note> : <>
      <Button theme={props.theme} label={busy ? "Matching…" : "Preview current draft"} disabled={busy || settings.status !== "ready" || !settings.values.enabled} onPress={() => void match(false)} />
      <Button theme={props.theme} label="Refresh metadata and preview" disabled={busy || settings.status !== "ready" || !settings.values.enabled} onPress={() => void match(true)} />
    </>}
    {capture && <Note theme={props.theme}>{capture.prompt}</Note>}
    {result && <Meta theme={props.theme}>{result.note}</Meta>}
    {result?.matches.map(skill => <View key={skill.path} style={{ gap: SPACE.xs }}>
      <Button theme={props.theme} label={(selected.has(skill.path) ? "✓ " : "+ ") + skill.name} onPress={() => setSelected(old => { const next = new Set(old); if (next.has(skill.path)) next.delete(skill.path); else next.add(skill.path); return next; })} />
      <Meta theme={props.theme}>{skill.description}</Meta><Meta theme={props.theme}>{skill.scope} · {skill.path} · matched: {skill.terms.join(", ")}</Meta>
    </View>)}
    {result && !result.matches.length && <Note theme={props.theme}>No confident metadata match. Your explicit skill choices remain available.</Note>}
    <Button theme={props.theme} label="Add selected references to draft" disabled={busy || !selected.size || !capture || !result || settings.status !== "ready" || settings.saving || !settings.values.enabled} onPress={() => {
      if (!capture || !result || settings.status !== "ready" || settings.saving || settings.revision !== capture.revision) { setMessage("Settings changed. Preview again."); return; }
      const applied = applyMatches(access, props.agentId, capture.baseline, capture.prompt, result.matches.filter(s => selected.has(s.path)), settings.values);
      setMessage(applied ? "References added. Review the composer and send when ready." : "The draft or focus changed. Preview again before adding references.");
      if (applied) { setSeed(undefined); setResult(null); setCapture(null); setSelected(new Set()); }
    }} />
    {message && <Note theme={props.theme}>{message}</Note>}
  </ScrollView>;
}
export function registerMatchingClient(client: PluginClientContext) {
  const host = client as unknown as SuggestionClient;
  const access = host.composers?.bind(client);
  type PanelSeed = { text?: string; suggestion?: { hostId: string; workspaceId: string; review: SuggestedReview } };
  const seeds = new Map<string, PanelSeed & { serial: number }>();
  let serial = 0;
  let disposed = false;
  function remember(agentId: string, input: PanelSeed = {}) {
    if (seeds.size >= 16) seeds.clear();
    seeds.set(agentId, { ...input, serial: ++serial });
  }
  const panel = client.addWorkspacePanel({ id: "skill-matching", title: "Skill matching", icon: "Sparkles", locations: ["explorer"], context: "agent", Component: props => {
    const seed = seeds.get(props.agentId);
    const suggestion = seed?.suggestion;
    const review = suggestion?.hostId === props.host.id && suggestion.workspaceId === props.workspaceId ? suggestion.review : undefined;
    return <MatchingPanel key={JSON.stringify([props.host.id, props.agentId, seed?.serial ?? 0])} {...props}
      access={access} seed={seed?.text} review={review}
      onReviewOpened={() => { if (seed && review) seed.suggestion = undefined; }}
      onSeedUsed={() => { if (seed) seed.text = undefined; }} />;
  } });
  const command = client.addCommandCenterItem({ id: "match-skills", title: "Match skills for this draft", icon: "Sparkles", context: "agent", onSelect({ agent, openPanel }) { remember(agent.id); openPanel("skill-matching", { location: "explorer" }); } });
  const slash = typeof client.addSlashCommand === "function" ? client.addSlashCommand({ name: "match-skills", description: "Preview relevant skills for this request", argumentHint: "request", context: "agent", onSubmit({ agent, args, openPanel }) { remember(agent.id, { text: args.slice(0, 16000) }); openPanel("skill-matching", { location: "explorer" }); } }) : undefined;
  function openSuggestedReview({ host: { id: hostId }, workspaceId, agentId }: SuggestionProps, review: SuggestedReview) {
    remember(agentId, { suggestion: { hostId, workspaceId, review } });
    try {
      client.openPanel("skill-matching", { workspaceId, agentId, location: "explorer" });
    } catch (error) {
      seeds.delete(agentId);
      throw error;
    }
  }
  const suggestions = typeof client.openPanel === "function" ? registerSuggestionPill(host, access, () => !disposed, openSuggestedReview) : undefined;
  return () => { disposed = true; seeds.clear(); suggestions?.(); panel(); command(); slash?.(); };
}
