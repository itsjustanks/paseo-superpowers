import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { usePaseo, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import {
  historyWindow,
  HistoryChanged,
  type HistorySource,
  type HistoryRequest,
  type TimelinePage,
} from "../shared/history-window";
import { stackPages } from "../shared/history-stack";
import { MarkdownPreview } from "./explorer/markdown-preview";
import { Button, Meta, Row } from "./kit";

type Theme = PluginAgentPanelProps["theme"];
type Entry = {
  seqStart: number;
  seqEnd: number;
  item: { type: string; text?: string; name?: string; status?: string };
};
type Agent = {
  id: string;
  workspaceId?: string | null;
  title?: string | null;
  archivedAt?: unknown;
  hidden?: boolean;
  internal?: boolean;
  background?: boolean;
  pendingPermissions?: unknown[];
  activeTurn?: unknown;
  status?: string;
};
type Page = TimelinePage<Entry> & { agent?: Agent | null };
type Handle = {
  timeline: HistorySource<Page> & {
    subscribe?(cb: (event: { event: { type: string } }) => void): (() => void) & { ready?: Promise<unknown> };
  };
  refresh(): Promise<{ agent?: Agent } | null>;
  send(text: string, options: { activeTurnBehavior: "queue"; messageId: string }): Promise<void>;
};
function owned(agent: Agent | undefined | null, agentId: string, workspaceId: string) {
  return (
    agent?.id === agentId &&
    agent.workspaceId === workspaceId &&
    !agent.hidden &&
    !agent.internal &&
    !agent.background
  );
}
function isMessage(row: Entry) {
  return row.item.type === "user_message" || row.item.type === "assistant_message";
}
export function groupEntries(entries: readonly Entry[]) {
  const groups: Entry[][] = [];
  for (const row of entries) {
    const last = groups.at(-1);
    if (last && !isMessage(row) && !isMessage(last[0])) last.push(row);
    else groups.push([row]);
  }
  return groups;
}

// Keep unusually long commands out of the text layout until explicitly opened.
// Step through every character without retaining a second copy of the page.
function Detail({ row, theme }: { row: Entry; theme: Theme }) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(0);
  const text = open ? JSON.stringify(row.item, null, 2) : "";
  const size = 4096;
  const name = row.item.name || row.item.type.replaceAll("_", " ");
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 10 }}
      >
        <Text numberOfLines={1} style={{ fontSize: 13, color: theme.colors.foreground }}>
          {open ? "− " : "+ "}
          {name}
          {row.item.status ? " · " + row.item.status : ""}
        </Text>
      </Pressable>
      {open && (
        <View style={{ padding: 10, gap: 6 }}>
          <Text selectable style={{ fontSize: 13, lineHeight: 19, color: theme.colors.foreground }}>
            {text.slice(start, start + size)}
          </Text>
          {text.length > size && (
            <Row>
              <Button
                theme={theme}
                label="Previous part"
                disabled={!start}
                onPress={() => setStart(start - size)}
              />
              <Button
                theme={theme}
                label="Next part"
                disabled={start + size >= text.length}
                onPress={() => setStart(start + size)}
              />
            </Row>
          )}
        </View>
      )}
    </View>
  );
}
function Group({ rows, theme, progressive }: { rows: Entry[]; theme: Theme; progressive: boolean }) {
  const [open, setOpen] = useState(false);
  const row = rows[0],
    mine = row.item.type === "user_message";
  const c = theme.colors;
  if (isMessage(row) && typeof row.item.text === "string" && row.item.text)
    return (
      <View
        style={{
          alignSelf: mine ? "flex-end" : "stretch",
          maxWidth: mine ? "92%" : "100%",
          padding: mine ? 12 : 2,
          borderRadius: 14,
          backgroundColor: mine ? c.surface2 : undefined,
        }}
      >
        {progressive && !mine && row.item.text.length <= 24000 ? (
          <MarkdownPreview text={row.item.text} theme={theme} />
        ) : (
          <Text selectable style={{ color: c.foreground, fontSize: 15, lineHeight: 22 }}>
            {row.item.text}
          </Text>
        )}
      </View>
    );
  const tools = rows.every((r) => r.item.type === "tool_call");
  const label = tools
    ? rows.length === 1
      ? "tool call"
      : "tool calls"
    : rows.length === 1
      ? "activity"
      : "activities";
  return (
    <View style={{ borderColor: c.border, borderWidth: 1, borderRadius: 10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={{
          minHeight: 44,
          paddingHorizontal: 12,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
          {rows.length} {label}
        </Text>
        <Text style={{ color: c.accent, fontSize: 13 }}>{open ? "Hide" : "Show"}</Text>
      </Pressable>
      {open && rows.map((r) => <Detail key={r.seqStart} row={r} theme={theme} />)}
    </View>
  );
}

export function PagedChat(props: PluginAgentPanelProps) {
  return <Chat key={JSON.stringify([props.host.id, props.workspaceId, props.agentId])} {...props} />;
}

export function Conversation(props: PluginAgentPanelProps) {
  return (
    <Chat key={JSON.stringify([props.host.id, props.workspaceId, props.agentId])} {...props} progressive />
  );
}

function pageKey(page: Page) {
  return JSON.stringify([page.epoch, page.startCursor?.seq]);
}

export function Chat({
  host,
  navigation,
  agentId,
  workspaceId,
  theme,
  tab,
  readOnly = false,
  progressive = false,
}: Pick<PluginAgentPanelProps, "agentId" | "workspaceId" | "theme" | "host" | "navigation"> & {
  readOnly?: boolean;
  progressive?: boolean;
  tab?: { setModified?(dirty: boolean): void; setTitle?(title: string | null): void };
}) {
  const api = usePaseo();
  const handle = useMemo(() => api.agents.ref(agentId) as unknown as Handle, [api, agentId]);
  const [pages, setPages] = useState<Page[]>([]);
  const stack = useRef<Page[]>([]);
  const page = pages.at(-1);
  const first = pages[0];
  const y = useRef(0);
  const heights = useRef(new Map<string, number>());
  const anchor = useRef<{ key: string; delta?: number } | null>(null);
  const allowEdge = useRef(true);
  const [loading, load] = useState(false),
    [error, fail] = useState("");
  const [draft, write] = useState(""),
    [sending, sendBusy] = useState(false),
    [delivery, say] = useState("");
  const [changed, markChanged] = useState(false);
  const [offline, setOffline] = useState(false);
  const mounted = useRef(false),
    serial = useRef(0),
    reading = useRef(false),
    posting = useRef(false);
  const retry = useRef<{ text: string; messageId: string } | undefined>(undefined);
  const atBottom = useRef(true);
  const scroll = useRef<ScrollView>(null),
    follow = useRef(true),
    dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const c = theme.colors;
  const agent = page?.agent;
  const archived = readOnly || !!agent?.archivedAt;
  const canSend = !!agent && !archived && !agent.pendingPermissions?.length;
  useEffect(() => {
    tab?.setModified?.(!!draft);
  }, [tab, draft]);
  useEffect(() => {
    tab?.setTitle?.(agent?.title || null);
  }, [tab, agent?.title]);

  function clearPages() {
    stack.current = [];
    anchor.current = null;
    heights.current.clear();
    setPages([]);
  }
  function adjacent(direction: "before" | "after") {
    if (reading.current) return;
    const edge = direction === "before" ? stack.current[0] : stack.current.at(-1);
    const cursor =
      direction === "before" ? edge?.hasOlder && edge.startCursor : edge?.hasNewer && edge.endCursor;
    if (!cursor) return;
    allowEdge.current = false;
    void read({ direction, cursor });
  }

  function schedule() {
    dirty.current = true;
    if (!follow.current || !atBottom.current) {
      markChanged(true);
      return;
    }
    if (timer.current || reading.current) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (mounted.current && dirty.current && follow.current && atBottom.current)
        void read({ direction: "tail" }, true);
    }, 1200);
  }
  async function read(request: HistoryRequest, background = false) {
    if (reading.current && background) return;
    const token = ++serial.current;
    reading.current = true;
    if (request.direction === "tail" && !background) anchor.current = null;
    if (!background) load(true);
    if (request.direction === "tail") dirty.current = false;
    try {
      const result = await historyWindow(handle.timeline, agentId, request);
      if (!mounted.current || serial.current !== token) return;
      if (!owned(result.agent, agentId, workspaceId)) throw new HistoryChanged();
      if (progressive && background && !atBottom.current) {
        dirty.current = true;
        markChanged(true);
        return;
      }
      const previous = stack.current;
      const next = progressive ? stackPages(previous, result, request) : [result];
      anchor.current = null;
      if (progressive && request.direction !== "tail") {
        // RN Web observes size, not movement. The newly mounted page always
        // measures, while a retained page may just move without a resize.
        const dropped = previous[0] && !next.includes(previous[0]);
        const removed = dropped ? heights.current.get(pageKey(previous[0])) : undefined;
        if (request.direction === "before") anchor.current = { key: pageKey(result) };
        else if (removed !== undefined) anchor.current = { key: pageKey(result), delta: -(removed + 14) };
        atBottom.current = false;
      } else if (!background) atBottom.current = !result.hasNewer;
      for (const key of heights.current.keys())
        if (!next.some((p) => pageKey(p) === key)) heights.current.delete(key);
      stack.current = next;
      setPages(next);
      follow.current = !next.at(-1)?.hasNewer;
      fail("");
      if (request.direction === "tail") {
        markChanged(false);
        allowEdge.current = true;
      }
      if (!background && !progressive && !follow.current) scroll.current?.scrollTo({ y: 0, animated: false });
      else if (!background && atBottom.current) scroll.current?.scrollToEnd({ animated: false });
    } catch (e) {
      if (!mounted.current || serial.current !== token) return;
      if (e instanceof HistoryChanged) {
        clearPages();
        follow.current = false;
      }
      fail(e instanceof HistoryChanged ? e.message : "Couldn’t load this page. Retry with Latest.");
    } finally {
      if (mounted.current && token === serial.current) {
        reading.current = false;
        load(false);
        if (dirty.current) schedule();
      }
    }
  }
  useEffect(() => {
    mounted.current = true;
    let stop: ReturnType<NonNullable<Handle["timeline"]["subscribe"]>> | undefined;
    try {
      if (!readOnly) {
        stop = handle.timeline.subscribe?.(({ event }) => {
          if (!mounted.current) return;
          if (event.type === "subscription_error") {
            setOffline(true);
            return;
          }
          if (event.type === "subscription_restored") setOffline(false);
          if (event.type === "rewind" || event.type === "replacement") {
            clearPages();
            follow.current = true;
            void read({ direction: "tail" });
            return;
          }
          schedule();
        });
        stop?.ready?.catch(() => {
          if (mounted.current) setOffline(true);
        });
        if (!stop) setOffline(true);
      }
    } catch {
      setOffline(true);
    }
    void read({ direction: "tail" });
    return () => {
      mounted.current = false;
      serial.current++;
      clearTimeout(timer.current);
      timer.current = undefined;
      stop?.();
    };
  }, [handle, readOnly]);
  async function send() {
    if (posting.current || !canSend || !draft.trim()) return;
    posting.current = true;
    sendBusy(true);
    say("");
    const text = draft;
    let attempted = false;
    try {
      const fresh = (await handle.refresh())?.agent;
      if (!mounted.current) return;
      if (
        !fresh ||
        !owned(fresh, agentId, workspaceId) ||
        fresh.archivedAt ||
        fresh.pendingPermissions?.length
      ) {
        say("Sending is unavailable. Check the chat and pending approvals.");
        return;
      }
      const attempt =
        retry.current?.text === text
          ? retry.current
          : {
              text,
              messageId: "paged-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2),
            };
      retry.current = attempt;
      attempted = true;
      await handle.send(text, { activeTurnBehavior: "queue", messageId: attempt.messageId });
      if (!mounted.current) return;
      retry.current = undefined;
      write((current) => (current === text ? "" : current));
      say(fresh.activeTurn ? "Queued for this chat." : "Sent to this chat.");
      void read({ direction: "tail" });
    } catch {
      if (mounted.current)
        say(
          attempted
            ? "Delivery unconfirmed. Check Latest before retrying."
            : "Couldn’t verify this chat. Your draft is saved here.",
        );
    } finally {
      posting.current = false;
      if (mounted.current) sendBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, minHeight: 0, minWidth: 0, backgroundColor: c.surface1 }}>
      <View style={{ width: "100%", maxWidth: 900, flex: 1, minHeight: 0, alignSelf: "center" }}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 8,
            gap: 6,
            borderBottomWidth: 1,
            borderColor: c.border,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text
              style={{ flex: 1, minWidth: 0, fontSize: 16, fontWeight: "600", color: c.foreground }}
              numberOfLines={1}
            >
              {agent?.title || (progressive ? "Conversation" : "Paged chat")}
            </Text>
            {agent && !archived && navigation?.openAgent && (
              <Button
                theme={theme}
                label="Open native chat"
                disabled={!!draft || sending}
                onPress={() => navigation.openAgent({ agentId, serverId: host.id })}
              />
            )}
          </View>
          {!progressive && (
            <Row>
              <Button
                theme={theme}
                label="Older"
                disabled={loading || !page?.hasOlder}
                onPress={() => {
                  if (page?.startCursor) void read({ direction: "before", cursor: page.startCursor });
                }}
              />
              <Button
                theme={theme}
                label="Newer"
                disabled={loading || !page?.hasNewer}
                onPress={() => {
                  if (page?.endCursor) void read({ direction: "after", cursor: page.endCursor });
                }}
              />
              <Button
                theme={theme}
                label={changed ? "Latest •" : "Latest"}
                disabled={loading}
                onPress={() => void read({ direction: "tail" })}
              />
            </Row>
          )}
          {progressive && (changed || !!error || offline || page?.hasNewer) && (
            <Button
              theme={theme}
              label={changed ? "New activity · Latest" : "Latest"}
              disabled={loading}
              onPress={() => void read({ direction: "tail" })}
            />
          )}
          {!!error && (
            <Text accessibilityLiveRegion="polite" style={{ color: c.statusDanger }}>
              {error}
            </Text>
          )}
          {offline && <Meta theme={theme}>Live updates unavailable. Choose Latest to refresh.</Meta>}
        </View>
        <ScrollView
          ref={scroll}
          accessibilityLabel="Conversation history"
          style={{ flex: 1, minHeight: 0, ...(progressive ? { overflowAnchor: "none" } : {}) }}
          contentContainerStyle={{ padding: 14, gap: 14 }}
          scrollEventThrottle={100}
          onScroll={({ nativeEvent: e }) => {
            const pos = e.contentOffset.y;
            const up = pos < y.current;
            const down = pos > y.current;
            y.current = pos;
            const remaining = e.contentSize.height - e.layoutMeasurement.height - pos;
            atBottom.current = remaining <= 48 && !(up && pos < 64);
            if (!progressive) return;
            if (pos > 64 && remaining > 64) allowEdge.current = true;
            if (!loading && !error && !reading.current && allowEdge.current) {
              if (up && pos < 64) adjacent("before");
              if (down && remaining < 64) adjacent("after");
            }
            if (follow.current && atBottom.current && dirty.current && !reading.current) schedule();
          }}
          onContentSizeChange={() => {
            if (follow.current && atBottom.current) scroll.current?.scrollToEnd({ animated: false });
          }}
        >
          {!page && loading && <Meta theme={theme}>Loading recent messages…</Meta>}
          {page && !page.entries.length && <Meta theme={theme}>No messages yet.</Meta>}
          {progressive && first && (
            <View style={{ height: 44, justifyContent: "center" }}>
              {first.hasOlder ? (
                <Button
                  theme={theme}
                  label="Load earlier messages"
                  disabled={loading}
                  onPress={() => adjacent("before")}
                />
              ) : (
                <Meta theme={theme}>Beginning of chat</Meta>
              )}
            </View>
          )}
          {pages.map((part) => {
            const key = pageKey(part);
            return (
              <View
                key={key}
                style={{ gap: 14 }}
                onLayout={(event) => {
                  if (!progressive) return;
                  const height = event.nativeEvent.layout.height;
                  if (!height || !stack.current.includes(part)) return;
                  heights.current.set(key, height);
                  if (anchor.current?.key !== key) return;
                  const delta = anchor.current.delta ?? height + 14;
                  anchor.current = null;
                  if (delta) {
                    y.current = Math.max(0, y.current + delta);
                    scroll.current?.scrollTo({ y: y.current, animated: false });
                    allowEdge.current = true;
                  }
                }}
              >
                {groupEntries(part.entries).map((rows) => (
                  <Group key={rows[0].seqStart} rows={rows} theme={theme} progressive={progressive} />
                ))}
              </View>
            );
          })}
          {progressive && page?.hasNewer && (
            <Button
              theme={theme}
              label="Load newer messages"
              disabled={loading}
              onPress={() => adjacent("after")}
            />
          )}
        </ScrollView>
        <View style={{ padding: 12, gap: 8, borderTopWidth: 1, borderColor: c.border }}>
          {!archived && !!agent?.pendingPermissions?.length && (
            <Meta theme={theme}>Approval pending in Paseo.</Meta>
          )}
          {archived && <Meta theme={theme}>Archived chat · Read only</Meta>}
          {!!delivery && <Meta theme={theme}>{delivery}</Meta>}
          {archived && !!draft && (
            <ScrollView style={{ maxHeight: 130 }}>
              <Text selectable style={{ color: c.foreground }}>
                {draft}
              </Text>
            </ScrollView>
          )}
          {!archived && (
            <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
              <TextInput
                multiline
                accessibilityLabel="Message this chat"
                placeholder="Message this chat"
                placeholderTextColor={c.foregroundMuted}
                value={draft}
                onChangeText={(value) => {
                  write(value);
                  say("");
                }}
                editable={!sending}
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 44,
                  maxHeight: 130,
                  borderColor: c.border,
                  borderRadius: 12,
                  borderWidth: 1,
                  padding: 10,
                  color: c.foreground,
                  fontSize: 15,
                }}
              />
              <Button
                theme={theme}
                primary
                busy={sending}
                disabled={!canSend || !draft.trim()}
                label={agent?.activeTurn ? "Queue" : "Send"}
                onPress={() => void send()}
              />
            </View>
          )}
        </View>
      </View>
    </View>
  );
}
