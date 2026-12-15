# Opening a chat

Select a chat in Superpowers **Chats**, search or the nested tree. Ordinary
conversations open in Paseo. When the first page looks expensive, Superpowers
opens a **Conversation** tab in that workspace. The same check applies when
opening a workspace whose focused tab is a native chat. File and terminal
tabs keep their usual behavior.

The Conversation tab starts at the latest reply. Scroll up to load older
messages in place, or choose **Load earlier messages** if the tool calls
are folded and the page is short. Only six pages stay mounted. Scroll down
to load newer messages again. **Latest** returns to live activity. The text
draft stays with this panel while you browse. Send uses the same agent and
queues behind any running turn. Open the native chat for attachments, model
selection, permission decisions and other Paseo controls.

## Account switches

The small two-arrow indicator marks a ZeroSub Codex handoff. The chat keeps
its original title and position among siblings. Selecting it follows the
active tab, even after a switch back. Open the row menu to revisit the
original chat or another earlier tab. Search also matches continuation titles.

Superpowers checks the visible `zerosub.continued-from` labels against the
local ZeroSub continuation index. With matching labels, the sidebar checks
the active member every five seconds while mounted. The host returns only
chat IDs. Pending, conflicting, hidden or incomplete groups stay separate,
as do chats on different hosts or in different workspaces. This changes only
the sidebar. ZeroSub owns the handoff, and Paseo keeps both native tabs,
drafts and provider histories.

## Manual recovery

If you see “Logical message too large”, choose **Open paged chat** from
the chat menu or use **Command Center → Resume chat**. This reader loads
small pages without asking Paseo for an entire turn.

**Older** and **Newer** move through stored activity. **Latest** returns to
the live tail. Tool calls are grouped. Expand a group, then an item to read
its details. The draft stays in this view while you browse. **Send** targets
the same agent and queues behind any running turn. An uncertain delivery
does not resend by itself. Check Latest before retrying.

The view supports text replies. Use native Paseo for attachments, settings,
permission decisions and provider controls. The view does not change the
provider session, rewrite history, clear context or start a new agent on open.
Native links, restored native tabs and other sidebar providers still use
Paseo's own pagination. The public SDK cannot intercept those requests.

## If a saved tab fails to open

Open **Command Center → Resume chat** on the host that owns the conversation.
Search by title or paste the exact Paseo chat ID. Pick the matching row.
You can read the last answer and send the next message from here. The lookup
uses chat metadata. Only the selected chat loads messages.

For an archived conversation, paste its full Paseo chat ID and choose
**Open by ID**. Direct links to Resume chat also work. The archive opens
read-only. It stays out of search results and chat mentions. Opening an
archive never restores the agent or sends a message. A new conversation
that references the old ID has its own session, even in the same workspace.

On supported clients, **Open native chat** returns to the same active
conversation on its original host. Send your draft or copy and clear it
first. Switching hosts clears the selection.

## Boundaries

- The host inspects up to two small projected pages on a click. It uses
  the progressive tab if the sample exceeds 512 KiB or the beginning of a
  turn extends beyond the sample. It sends the client only a routing hint.
  This is a heuristic. On older hosts, timeouts and unavailable layouts,
  normal clicks use native navigation. **Open native chat** bypasses the check.
- The view requests at most 40 projected entries at once, without expanding
  whole turns. Paseo can include extra linked tool updates at the start of a
  page. The reader keeps that tail together up to 80 entries and retains
  at most 240 entries across pages. Larger tails get one attempt at the
  smallest request. A size rejection halves the limit at the same cursor.
  An individually oversized entry cannot be split by the SDK. A changed
  history or invalid cursor requires a fresh tail read. This never silently
  skips an entry.
- Completion reports examine at most 512 items in 13 small requests with a
  four-million-character sample limit. Partial reports cannot start an
  automatic CI follow-up. CI confirmations still check the latest turn
  and never reuse an earlier green result.
- Agent guidance suggests saving reusable scripts in private task storage,
  invoking them by path, and reusing job IDs. Providers decide which shell
  commands to execute. No shell interception, command replay, or output
  deletion is performed.
