import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard } from "@getpaseo/plugin/client/ui";
import { CONTEXT_HANDOFF, contextDiagnostics } from "../shared/context-diagnostics";
import { copyToClipboard } from "./feedback";
import { Meta, Note } from "./kit";

type Theme = PluginSurfaceProps["theme"];
const tokens = (value: number | null) => value === null ? "unknown" : value.toLocaleString();

function ContextWarning({ theme, threshold, dismiss }: { theme: Theme; threshold: number; dismiss: () => void }) {
  const [feedback, setFeedback] = useState("");
  return <>
    <Note theme={theme} tone="warning">
      Context reached the {threshold}% warning threshold. Before the next turn, capture the current goal and next step so you can continue in a fresh chat if needed.
    </Note>
    <SettingsCard>
      <SettingsAction label="Handoff outline for a fresh chat" actionLabel="Copy outline" onPress={() => {
        void copyToClipboard(CONTEXT_HANDOFF).then(ok => setFeedback(ok ? "Outline copied." : "Could not copy the outline."));
      }} />
      <SettingsAction label="Dismiss this context warning" actionLabel="Dismiss" onPress={dismiss} />
    </SettingsCard>
    {feedback ? <Meta theme={theme}>{feedback}</Meta> : null}
  </>;
}

export function ContextDiagnostics({ theme, hostId, agentId, revision }: {
  theme: Theme;
  hostId: string;
  agentId: string;
  revision: string;
}) {
  const read = useRpc(contextDiagnostics);
  const [dismissed, setDismissed] = useState<string>();
  const query = useQuery({
    queryKey: ["agent-controls", hostId, "context", agentId, revision],
    queryFn: () => read({ agentId }),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    gcTime: 0,
    retry: false,
  });
  const result = query.isError ? undefined : query.data;
  const reading = result?.reading;
  const warning = result?.warning;
  const distinctSkills = reading?.skills ? reading.skills.locations - reading.skills.extra : 0;
  const evidence = reading?.evidence;
  const compaction = evidence?.compaction;
  return <>
    <SettingsCard>
      <SettingsAction label="Refresh context" actionLabel="Refresh" disabled={query.isFetching} onPress={() => { void query.refetch(); }} />
    </SettingsCard>
    {reading ? <>
      <Meta theme={theme}>{reading.provider}{reading.model ? ` / ${reading.model}` : ""}</Meta>
      <Note theme={theme}>Last reported context · {tokens(reading.used)} used / {tokens(reading.maximum)} max tokens
        {reading.percent === null ? "" : ` · ${reading.percent.toFixed(1)}%`}
      </Note>
      <Meta theme={theme}>{reading.change === null
        ? "Context change unknown until comparable readings differ."
        : `Change since previous distinct reading · ${reading.change > 0 ? "+" : ""}${reading.change.toLocaleString()} tokens`}
      </Meta>
      {warning && warning.id !== dismissed ? <ContextWarning key={warning.id} theme={theme}
        threshold={warning.threshold} dismiss={() => setDismissed(warning.id)} /> : null}
      <Meta theme={theme}>{compaction
        ? `Provider reported completed compaction${compaction.trigger ? ` (${compaction.trigger})` : ""}${compaction.timestamp ? ` · ${new Date(compaction.timestamp).toLocaleString()}` : ""}${compaction.preTokens === null ? "" : ` · ${tokens(compaction.preTokens)} tokens before`}.`
        : "Compaction unknown. No completed marker available from the recent timeline."}
      </Meta>
      <Meta theme={theme}>{evidence?.completedSkillCalls
        ? `${evidence.completedSkillCalls} completed Claude Skill ${evidence.completedSkillCalls === 1 ? "call" : "calls"} in recent timeline. Skill identity and token overhead unknown.`
        : "Skill use and token overhead unknown."}
      </Meta>
      <Meta theme={theme}>Cached input in last usage · {tokens(reading.cachedInput)}{reading.cachedInput === null ? "" : " tokens"}</Meta>
      <Meta theme={theme}>{reading.instructions
        ? `Host instructions · ${tokens(reading.instructions.characters)} characters · ${tokens(reading.instructions.repeated)} in repeated lines of 32+ characters. Token cost unknown.`
        : "Instruction repetition and token overhead unknown."}</Meta>
      {reading.skills && <Meta theme={theme}>
        {`Skill scan · ${distinctSkills} distinct ${distinctSkills === 1 ? "name" : "names"} across ${reading.skills.locations} ${reading.skills.locations === 1 ? "location" : "locations"}${reading.skills.partial ? " · partial scan" : ""}. Copies on disk don’t indicate repeated context use.`}
      </Meta>}
    </> : <Note theme={theme}>{query.isPending ? "Reading provider context…" : "Context usage unavailable. Refresh to retry."}</Note>}
  </>;
}
