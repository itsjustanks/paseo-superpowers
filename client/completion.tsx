import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc, useSettings, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { completionCapture, completionSchema, completionKind, completionSettings, type Completion } from "../shared/completion";
import { agentControlsSettings } from "../shared/agent-controls";
import { Chip, Meta, RADIUS, SPACE, TYPE, type Tone } from "./kit";
import type { PluginClientContext } from "@getpaseo/plugin/client";

type Props = PluginTimelineItemProps<Completion>;
export function CompletionSettings() {
  const setting = useSettings(completionSettings);
  if (setting.status !== "ready") return null;
  const { values, saving, saveError } = setting;
  const save = (patch: Partial<typeof values>) => { void setting.save({ ...values, ...patch }, setting.revision); };
  return <SettingsSection title="Follow-through" info={saveError || "Host-wide. Reports use the current turn without another model call. Guidance starts on the next session open. GitHub Actions uses the host’s gh login and can start billable follow-up turns."}>
    <SettingsCard>
      <SettingsSelect label="Completion reports" value={values.reports} disabled={saving}
        options={[{ value: "work", label: "Work and reviews" }, { value: "visual", label: "Visual work only" }, { value: "off", label: "Off" }]}
        onValueChange={value => { if (value === "work" || value === "off" || value === "visual") save({ reports: value }); }} />
      <SettingsSelect label="Agent guidance" value={values.guidance ? "on" : "off"} disabled={saving}
        options={[{ value: "on", label: "On" }, { value: "off", label: "Off" }]}
        onValueChange={value => save({ guidance: value === "on" })} />
      <SettingsSelect label="GitHub Actions" value={values.ciFollowThrough ? "on" : "off"} disabled={saving}
        options={[{ value: "off", label: "Off" }, { value: "on", label: "Resume unfinished work" }]}
        onValueChange={value => save({ ciFollowThrough: value === "on" })} />
    </SettingsCard>
  </SettingsSection>;
}

function Capture({ agentId, host, theme, capture }: Pick<Props, "agentId" | "host" | "theme"> & { capture: Completion["captures"][number] }) {
  const load = useRpc(completionCapture);
  const [expanded, setExpanded] = useState(false);
  const [frameWidth, setFrameWidth] = useState(0);
  const ratio = capture.aspectRatio;
  const [invalid, setInvalid] = useState(false);
  const image = useQuery({ queryKey: [completionKind, host.id, agentId, capture.id],
    queryFn: () => load({ agentId, id: capture.id }), retry: false, gcTime: 0, refetchOnWindowFocus: false });
  const c = theme.colors;
  return <View style={{ gap: SPACE.xs, minWidth: 0, flexGrow: 1, flexBasis: expanded ? "100%" : 226 }}>
    {image.data && !invalid
      ? <Pressable accessibilityRole="button" accessibilityLabel={(expanded ? "Shrink " : "Enlarge ") + capture.label}
          accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => setExpanded(!expanded)}
          onLayout={event => setFrameWidth(event.nativeEvent.layout.width)}
          style={{ backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS.control, overflow: "hidden" }}>
          <Image source={{ uri: image.data.uri }} resizeMode="contain" onError={() => setInvalid(true)}
            style={{ width: "100%", height: !expanded ? 170 : ratio && frameWidth
              ? Math.min(460, Math.max(170, Math.ceil((frameWidth - 2) / ratio))) : 460 }} />
        </Pressable>
      : <Meta theme={theme}>{image.isError || invalid ? "Capture unavailable or changed" : "Checking capture…"}</Meta>}
    <Text selectable style={{ color: c.foregroundMuted, ...TYPE.small }}>{capture.label}</Text>
  </View>;
}

export function recapStatus(d: Completion): [string, Tone] {
  if (d.outcome === "failed") return ["Turn failed", "danger"];
  if (d.outcome === "canceled") return ["Turn canceled", "warning"];
  if (d.checks.failed || d.workers.failed || d.toolFailures || d.workers.canceled) return ["Review needed", "warning"];
  if (d.watching) return ["Following work", "neutral"];
  if (d.incomplete || d.openTasks || d.checks.unknown || d.unavailable || (d.visual && !d.captures.length))
    return ["Needs review", "warning"];
  return ["Turn ended", "neutral"];
}

function ContextNotice({ percent, theme }: { percent: number; theme: Props["theme"] }) {
  const state = useSettings(agentControlsSettings);
  if (state.status !== "ready" || percent < state.values.contextWarningPercent) return null;
  return <Meta theme={theme}>Context at {percent.toFixed(1)}% when last checked. Review usage or copy a handoff in Agent controls.</Meta>;
}

export function CompletionCard({ item: { data: d }, ...props }: Props) {
  const { theme, host, agentId } = props;
  const c = theme.colors;
  const [label, tone] = recapStatus(d);
  const { checks: k, workers: w } = d;
  const count = (n: number | null, noun: string, suffix = "") => n && n + " " + noun + (n === 1 ? "" : "s") + suffix;
  const facts = [count(d.edits, "file", " edited"), count(k.passed, "check", " passed"),
    count(k.failed, "check", " failed"), count(k.unknown, "check", " unconfirmed"),
    !k.passed && !k.failed && !k.unknown && "No check results observed",
    count(d.toolFailures, "tool error"), count(d.openTasks, "open task"),
    count(w.active, "worker", " active"), count(w.finished, "worker", " finished"),
    count(w.failed, "worker", " failed"), count(w.canceled, "worker", " stopped"),
    count(d.background, "background job")].filter(Boolean);
  return <View style={{ minWidth: 0, gap: SPACE.row, padding: SPACE.md, borderRadius: RADIUS.card,
    borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: SPACE.sm, justifyContent: "space-between" }}>
      <Text accessibilityRole="header" style={{ color: c.foreground, ...TYPE.section }}>{d.visual ? "Visual recap" : "Work recap"}</Text>
      <Chip theme={theme} label={label} tone={tone} />
    </View>
    {d.summary ? <Text selectable style={{ color: c.foreground, ...TYPE.lead }}>{d.summary}</Text> : null}
    <Meta theme={theme}>{facts.join("  ·  ")}</Meta>
    {!!d.captures.length && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
      {d.captures.map(capture => <Capture key={[host.id, agentId, capture.id].join("/")} {...props} capture={capture} />)}
    </View>}
    {d.visual && (!d.captures.length || d.unavailable > 0) && <Meta theme={theme}>{d.unavailable
      ? "Some images were unavailable. Only this turn’s supported chat captures can be shown."
      : "No supported screenshots were attached to this turn."}</Meta>}
    {d.contextPercent !== undefined && <ContextNotice percent={d.contextPercent} theme={theme} />}
    {d.incomplete && <Meta theme={theme}>Partial results. Check outstanding work before relying on this report.</Meta>}
    {d.watching && <Meta theme={theme}>Waiting for the remaining work. This card updates in place.</Meta>}
  </View>;
}

export function registerCompletionCard(client: PluginClientContext) {
  if (!client.addTimelineRenderer) return;
  const remove = client.addTimelineRenderer({ kind: completionKind, version: 1, schema: completionSchema, Component: CompletionCard });
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    remove();
  };
}
