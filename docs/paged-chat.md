# Paged chat

Superpowers **Chats**, search results and workspace rows open directly in
Paseo. If you see “Logical message too large”, choose **Open paged chat**
from the chat menu or use **Command Center → Resume chat**. This reader
loads small pages without asking Paseo for an entire turn.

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

- Opening a row does not read history or estimate its size. Streamed
  updates can span many sequence numbers without producing a large message.
- The view requests at most 40 projected entries at once, without expanding
  whole turns. A size rejection halves the row limit at the same cursor.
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
