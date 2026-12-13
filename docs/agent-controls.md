# Agent controls integration

This module uses the installed public `@getpaseo/plugin` / `@getpaseo/client` 0.11.1 contracts. No
daemon-private imports, live schema edits, BB config writes, provider-default overrides, startup model calls,
server timers, or background agent creation.

## Open agent controls

Open Tools → Settings → Agent controls and skill classifier. Open Agent controls in a chat for workspace
classification and context diagnostics. The host settings also control [completion reports](follow-through.md).

Contracts exported from `shared/agent-controls.ts`:

- `agentControlsSettings`: version 1, host-scoped preferences and category assignments. Defaults: 80% warning
  threshold, empty classifier provider/model, empty categories. Blank model resolves only the current catalog
  entry marked `isDefault`. The public SDK requires `provider/model`; if the catalog has no declared default,
  the action requests an explicit selection instead of guessing. Settings updates use the SDK revision and
  preserve other fields.
- `agentControlsDiagnostics`: native visible-agent count (marked partial if paginated), native Git throttle, and
  optional agent context usage. Reads only; does not open sessions or send turns.
- `contextDiagnostics` in `shared/context-diagnostics.ts`: the ongoing context reading for the selected agent.
  The existing `registerAgentControls` server contribution registers the RPC and clears observations on
  cleanup. The existing `AgentControlsPanel` renders it. There are no additional entrypoint registrations.
- `agentClassifierModels`: native model catalog for a selected provider, with explicit errors.
- `suggestSkillCategory`: exact existing placement first, then an unambiguous same-prefix family match.
  `useModel: true` explicitly authorizes a single separate native classifier chat in the supplied workspace,
  only if the free paths did not answer. It returns a suggestion, never a stored assignment. Below 0.8
  confidence or malformed output goes to review.

## Exact limits and behavior

1. In a chat's Agent Controls panel, the latest SDK snapshot is read on open, every 15 seconds while foreground
   with the panel mounted, and on manual refresh. The reported used and maximum token counts are shown
   independently, and percentage is available only when both are known. Growth or decline is the difference
   from the preceding distinct count for the same provider and known model. The reported session ID and
   capacity must also match when available.
   Repeated reads of one count keep that difference stable. Missing data and changes in comparison fields
   reset the baseline. The sampler keeps one count and its last delta per chat for up to 64 chats in host
   process memory. Continuity resets after 30 minutes without reads, on eviction, or on plugin restart.
2. A single inline warning stays visible for each above-threshold episode. Dismissal lasts while that panel
   stays mounted. Missing counts do not re-arm it. A reported reading below the current threshold, a change
   of provider, model or reported session, or a sampler reset starts fresh. Copy outline puts a blank handoff
   template on the device clipboard. The user can fill it in and continue in a fresh chat. Diagnostics do not
   send turns, run models, change chats, or request compaction.
3. On the first reading and then at roughly one-minute intervals, diagnostics inspect the latest 40
   projected SDK timeline entries. A change of provider, model or reported session refreshes evidence early.
   A completed compaction marker is positive evidence, with a trigger or pre-compaction token count only when
   reported. A token decrease alone does not establish compaction. Completed Claude `Skill` calls with distinct
   call IDs provide a count of observable skill activity in that window. The count cannot identify repeated
   use of the same skill. The SDK can include text in timeline responses, but diagnostics only inspect event
   tags and scalar metadata and retain only the summarized evidence. Cached input tokens are displayed
   when reported. Separately, diagnostics count characters in the host's appended instructions and in
   duplicate trimmed lines of at least 32 characters. Only counts are retained. After a matching preview,
   the panel can also show the number of scanned skill locations and extra copies sharing a name for one
   minute. This reuses the matching index and never loads skill bodies. A duplicate location cannot
   establish that the same skill was injected twice. Attributable token costs remain unknown.
4. The public SDK has no global/per-host agent admission or concurrency-setting API. Do not substitute an
   `agent.create` hook: it cannot gate turns/resumes and would imply a limit it does not enforce. Existing
   native Git throttling is displayed read-only; its limits are distinct from agent limits and are not in the
   public patch schema. This module neither changes nor bypasses existing scheduler limits.
5. Categories belong to Tools settings on this host. This does not implement BB's hub publication, category
   sync, MCP catalog sync, or deletion. Existing Tools skill/MCP features remain the integration point for those
   operations. Neither discovery nor classification edits original skills. The UI does not overwrite existing
   assignments.
6. Provider/model preferences affect only the explicit classifier action, never unrelated agents, metadata
   generation, or provider defaults. The classifier is a visible native chat, not a hidden worker. It retains
   history and exposes an Open chat action. Its prompt requests no tools and supplies no preapproved MCP tools;
   the SDK does not provide a universal deny-all provider-native tool policy. Provider permissions still apply;
   this is not a sandbox guarantee.
7. Classifier runs are serialized within this contribution. A private atomic 0600 state file under
   `$PASEO_HOME/plugin-data/agent-controls/classifier.json` records the last active classifier. A
   timed-out/permission/error response retains the chat, with no cancel/archive/retry. Subsequent runs re-read
   that agent's native status, including after plugin restart, and refuse while running/unknown. An unreadable
   state file fails closed. There is a small create-to-state-write crash window; no durable native transaction
   or auto-recovery is claimed. This is not cross-process or cross-host admission control.
8. Reading provider models is free of model turns. Clicking Run model may incur provider usage. Settings load,
   diagnostics, family matching, remount/restart, and the test suite never request paid work.

## Verification

Focused Vitest fixtures mock the public SDK; they do not run paid turns or create real agents. Tests cover
defaults and persistence across contribution restart, context validation, partial/unavailable diagnostics,
family conflicts and preserved placements, configured/default model routing, stale model rejection, review
thresholds, retained timeouts across restart, and UI persistence/overwrite guards. Context tests also cover
cross-provider growth, unknowns, recent timeline evidence, concurrent reads, foreground polling, warning
deduplication and the clipboard outline. Full project TypeScript
validates against the installed public declarations. Live model behavior, native daemon restart, and visual
device review are not exercised by these fixtures.
