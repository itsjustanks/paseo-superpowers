# Paged chat

Use Superpowers **Chats** and select a conversation. On supported hosts the
plugin checks only the chat you open. Ordinary conversations use the native
Paseo view. A very long turn can cause Paseo to request more data than a
single message can carry. Superpowers opens a workspace panel for that chat
when it detects this risk. You can also use the chat menu → **Open paged chat**.

**Older** and **Newer** move through stored activity. **Latest** returns to
the live tail. Tool calls are grouped. Expand a group, then an item to read
its details. The draft stays in this panel while you browse. **Send** targets
the same agent and queues behind any running turn. An uncertain delivery
does not resend by itself. Check Latest before retrying.

The panel supports text replies. Use native Paseo for attachments, settings,
permission decisions and provider controls. The panel does not change the
provider session, rewrite history, clear context or start a new agent on open.
Native links, restored native tabs and other sidebar providers still use
Paseo's own pagination. The public SDK cannot intercept those requests.

## Boundaries

- The host probes a single tail row and, for longer histories, up to 40
  recent rows and a previous sample. A matching turn more than 4,096
  sequence positions back indicates risk. Sequence numbers include streaming
  updates. A long lightweight turn may qualify and a short heavy turn may
  need the manual option. Only a routing decision returns from the probe.
- The panel requests at most 40 projected entries at once, without expanding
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
