# Completion reports

Open **Tools → Settings → Agent controls → Follow-through**. Choose **Work and reviews** (default),
**Visual work only** or **Off**. The separate **Agent guidance** setting adds a short reporting checklist
on the next interactive session open on hosts with the public open hook. It skips history and hidden
helpers. The checklist leaves model choices, profiles, permissions and saved prompts alone.

## Read a report

After an eligible top-level turn ends, Superpowers adds one timeline card. It uses the latest available
assistant summary, recorded edits, recognized checks, errors, remaining tasks and the status of observed
child work. An ordinary conversation without work evidence normally produces no card. Failed and canceled
turns retain their outcome even if the last assistant message sounded positive.

- **Following work** means the host still reports background work or a tracked child is active. The same
  card updates when observed children finish, fail or stop. The host count is chat-wide and can overlap
  with child work. Don't add the counts together.
- **Needs review** can indicate missing evidence, open tasks or checks without a result. A tool error,
  failed check or failed worker is also flagged. A passed check requires a recognized command and a reported
  zero exit code. The summary is the agent's account of the work. Always check the recorded results.
- **Turn ended** describes the turn. It cannot establish that the whole project is complete. Providers
  vary in their reporting of tool details, child work and context usage. Shell pipelines, external CI and
  provider-private workers may be invisible.

A report waits briefly for the chat to settle. Active work is rechecked every 15 seconds for up to
30 minutes. Tracking stops on a newer parent turn, close, archive or plugin shutdown. A report already
visible at that point is a snapshot. The plugin starts no agent turn, submits no approval, retries no
command and makes no model call for reporting.

## Include images

For the [visual review workflow](../skills/visual-design-review/SKILL.md), save new redacted PNG or
JPEG images under `$PASEO_THREAD_STORAGE/reviews/` when Gen-UI chat storage is available. Use a new name
for each capture and link it in the assistant reply, for example `![Mobile](reviews/layout/phone.png)`.
A supported `paseo-compare` pair works too. Images must be at most 512 KiB each, 8 million pixels total
per image and 8192 pixels on either edge. An explicitly referenced image in the chat's own
`.paseo/captures/<full-chat-uuid>/` directory in the workspace is also supported. The reporter does
not write screenshots to a checkout. The macOS reader requires system Python 3.

The card keeps up to four distinct references from the **same turn**. A later text-only message
in that turn can leave out the images without losing them. The plugin never borrows an earlier
turn's images or searches other chats, tool output, folders or URLs for replacements. If no supported
capture was supplied, a detected visual task says so. The plugin does not take screenshots by itself.

The daemon validates each file, records a digest and verifies the bytes again on retrieval. The
timeline item contains labels and opaque references, without file paths or embedded image bytes.
Image access expires when the chat closes, its entry leaves the bounded cache or the plugin stops.
Authorized Paseo clients for the chat can see the report. Guest View projects user and assistant
messages only and excludes these plugin rows. Redact sensitive material before sharing any capture.

## Provider support

The plugin uses [Paseo lifecycle events](https://paseo.sh/docs/plugins/hooks) and the same report format
across providers. It accepts a turn-scoped inline timeline on older hosts. On hosts sending only an ID,
it fetches the latest whole turn and accepts entries carrying that exact ID. Missing IDs and conflicting
turns are skipped. A card can include a context warning when the provider supplies both counts.
Open **Agent controls** in the chat for [context readings and a handoff template](agent-controls.md).
[Skill suggestions](skill-matching.md) have their own host preferences.

## GitHub Actions

In **Tools → Settings → Agent controls → Follow-through**, set **GitHub Actions** to
**Resume unfinished work**. This is a host-wide opt-in, independent of report visibility.
It requires Git, an authenticated GitHub CLI on the daemon's PATH, a local GitHub.com
origin and Paseo's public queue API. A follow-up uses the original chat's model,
account, tools and permissions. It can incur provider charges.

On the next interactive open, enabled guidance teaches the agent to finish a blocked turn
with a separate line containing `CI pending: <full 40-character HEAD SHA>`. An explicit
handoff works with any provider. A final response reporting pending or failed checks
after an observed Git push or GitHub CLI check can also qualify. No historical chat
scan runs when you enable the setting.

The host checks GitHub check runs and commit statuses for the exact local commit.
Waiting uses no model calls. Empty results keep waiting. Incomplete results, missing
access and network errors never count as success. After two consistent terminal
readings the plugin checks the checkout, original turn, chat, permission requests
and queue again. A pass asks the agent to recheck reviews and finish the requested task.
Failure or cancellation asks it to inspect the logs, diagnose the cause and repair only
what was requested. Job names and log contents never become automatic instructions.
The watcher grants no approval to merge, deploy or bypass checks.

- Sending another message or closing or archiving the chat cancels the watch. Switching
  the setting off cancels all pending watches. Already submitted turns are unaffected.
- The host watches up to 16 chats for six hours, normally polling every 45 seconds.
  Six consecutive read failures stop a watch. Follow-ups are limited to one per commit
  per chat within six hours and three automated commits in a chain.
- A private journal in the plugin data directory holds target IDs, repository details,
  paths, deadlines and delivery receipts. It contains no prompts or CI logs. After
  reload, pending watches rebind on the next lifecycle event or host status request.
- Paseo cannot atomically check chat state and send. A racing turn can queue the
  follow-up. A lost send acknowledgement is never automatically replayed.
