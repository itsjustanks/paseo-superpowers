import { useLayoutEffect, useRef, useState, type ComponentType } from "react";
import * as sdk from "@getpaseo/plugin/client";
import * as ui from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { draftMatchQuery, matchingSettings, previewMatches } from "../../shared/request-matching";
import { focusedDraft, type Access } from "./composer";

// These public APIs postdate the SDK used for the plugin's minimum-version types.
const { useComposers } = sdk as unknown as { useComposers?: Access };
const { ComposerPill } = ui as unknown as {
  ComposerPill?: ComponentType<{ icon: string; label: string; title: string; onPress(): void }>;
};
export type SuggestionProps = { host: { id: string }; workspaceId: string; agentId: string };
export type SuggestionClient = {
  composers?: Access;
  addComposerPillItem?(item: { id: string; title: string; Component: ComponentType<SuggestionProps> }): () => void;
};
export type PreviewResult = z.output<typeof previewMatches.output>;
export type Capture = { baseline: string; prompt: string; revision: string };
export type SuggestedReview = { capture: Capture; result: PreviewResult };

const DEBOUNCE_MS = 750;
const REUSE_MS = 30_000;

function SuggestionPill({ agentId, access, active, onReview }: {
  agentId: string;
  access: Access;
  active(): boolean;
  onReview(review: SuggestedReview): void;
}) {
  const settings = sdk.useSettings(matchingSettings);
  const preview = sdk.useRpc(previewMatches);
  const [mine] = useComposers!({ agentId });
  const [focused] = useComposers!({ focused: true });
  const baseline = mine && mine === focused && mine.context === "agent" ? mine.prompt : undefined;
  const revision = settings.status === "ready" && !settings.saving && settings.values.enabled && settings.values.automaticSuggestions !== false
    ? settings.revision : undefined;
  const recent = useRef<{ query: string; revision: string; at: number; pending: Promise<PreviewResult | null> }>(undefined);
  const inFlight = useRef<Promise<PreviewResult | null>>(undefined);
  const current = useRef<SuggestedReview>(undefined);
  const [review, setReview] = useState<SuggestedReview>();

  useLayoutEffect(() => {
    setReview(undefined);
    const query = baseline !== undefined ? draftMatchQuery(baseline) : undefined;
    if (revision === undefined || baseline === "") recent.current = undefined;
    if (baseline === undefined || revision === undefined || !query) return;
    let cancelled = false;
    const stillCurrent = () => !cancelled && active() && focusedDraft(access, agentId)?.prompt === baseline;
    const timer = setTimeout(async () => {
      if (!stillCurrent()) return;
      let lookup = recent.current;
      if (!lookup || lookup.query !== query || lookup.revision !== revision || Date.now() - lookup.at >= REUSE_MS) {
        if (inFlight.current) await inFlight.current;
        if (!stillCurrent()) return;
        const pending = Promise.resolve()
          .then(() => stillCurrent() ? preview({ agentId, prompt: query, automatic: { revision } }) : null)
          .catch(() => null);
        inFlight.current = pending;
        void pending.then(() => { if (inFlight.current === pending) inFlight.current = undefined; });
        lookup = { query, revision, at: Date.now(), pending };
        recent.current = lookup;
      }
      const result = await lookup.pending;
      if (result?.matches.length && stillCurrent()) {
        const next = { capture: { baseline, prompt: baseline, revision }, result };
        current.current = next;
        setReview(next);
      }
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      current.current = undefined;
      clearTimeout(timer);
    };
  }, [access, active, agentId, baseline, preview, revision]);

  if (!ComposerPill || !review || review.capture.baseline !== baseline || review.capture.revision !== revision) return null;
  const count = review.result.matches.length;
  return <ComposerPill icon="Sparkles" label={count === 1 ? "1 skill" : `${count} skills`} title="Review suggested skills" onPress={() => {
    if (active() && current.current === review && focusedDraft(access, agentId)?.prompt === baseline) onReview(review);
  }} />;
}

export function registerSuggestionPill(client: SuggestionClient, access: Access | undefined, active: () => boolean, openReview: (props: SuggestionProps, review: SuggestedReview) => void) {
  if (!access || typeof useComposers !== "function" || !ComposerPill || !client.addComposerPillItem) return;
  return client.addComposerPillItem({
    id: "skill-suggestions",
    title: "Suggested skills",
    Component: props => <SuggestionPill key={JSON.stringify([props.host.id, props.workspaceId, props.agentId])}
      agentId={props.agentId} access={access} active={active} onReview={review => openReview(props, review)} />,
  });
}
