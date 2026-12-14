import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { usePaseo, useRpc, type PluginClientContext, type PluginScreenProps } from "@getpaseo/plugin/client";
import { chatMentionSearch } from "../shared/chat-mentions";
import { Chat } from "./paged-chat";
import { resumeScreenId } from "./history-navigation";
import { Button, Meta } from "./kit";

const localId = /^[a-zA-Z0-9_-]{1,128}$/;
const exactId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
type Props = Pick<PluginScreenProps, "host" | "theme" | "params" | "navigation">;

export function registerResumeChat(client: PluginClientContext) {
  if (typeof client.addScreen !== "function" || typeof client.openScreen !== "function") return;
  client.addScreen({ id: resumeScreenId, title: "Resume chat", Component: ResumeChat });
  client.addCommandCenterItem({
    id: resumeScreenId,
    title: "Resume chat",
    icon: "MessagesSquare",
    context: "global",
    keywords: ["open", "recover", "history", "paged", "large", "chat ID", "archived"],
    onSelect({ openScreen }) {
      openScreen({ screenId: resumeScreenId });
    },
  });
}

export function ResumeChat({ host, params, theme, navigation }: Props) {
  // Screen params can survive the native host picker. Never resolve a chat
  // reference on a different host, even when its local ID happens to exist.
  const initial =
    params?.hostId === host.id && localId.test(params.agentId ?? "") ? params.agentId : undefined;
  const workspace = initial ? params.workspaceId : undefined;
  return (
    <Resume
      key={JSON.stringify([host.id, initial, workspace])}
      host={host}
      theme={theme}
      navigation={navigation}
      initial={initial}
      workspace={workspace}
    />
  );
}

type Result = { id: string; title: string; workspace?: string };
function Resume({
  host,
  navigation,
  theme,
  initial,
  workspace,
}: Omit<Props, "params"> & { initial?: string; workspace?: string }) {
  const [selected, select] = useState(initial);
  const [query, change] = useState("");
  const [message, note] = useState("");
  const api = usePaseo();
  const [target, setTarget] = useState<{ agentId: string; workspaceId: string; readOnly: boolean }>();
  useEffect(() => {
    if (!selected) return;
    let current = true;
    const unavailable = () => {
      if (!current) return;
      note("That chat is unavailable on this host. Search for another chat or switch hosts.");
      select(undefined);
    };
    const timer = setTimeout(() => {
      unavailable();
      current = false;
    }, 10000);
    void (async () => {
      const agent = (await api.agents.ref(selected).refresh())?.agent;
      if (!current) return;
      clearTimeout(timer);
      if (
        !agent ||
        agent.id !== selected ||
        ("background" in agent && agent.background) ||
        ("hidden" in agent && agent.hidden) ||
        ("internal" in agent && agent.internal) ||
        !agent.workspaceId ||
        (selected === initial && workspace && workspace !== agent.workspaceId)
      )
        return unavailable();
      setTarget({ agentId: agent.id, workspaceId: agent.workspaceId, readOnly: !!agent.archivedAt });
    })().catch(unavailable);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [api, selected, initial, workspace]);
  if (target) return <Chat {...target} theme={theme} host={host} navigation={navigation} />;
  if (selected)
    return (
      <View style={{ padding: 20 }}>
        <Meta theme={theme}>Opening chat…</Meta>
      </View>
    );
  return <Picker host={host} theme={theme} query={query} change={change} message={message} select={select} />;
}

function Picker({
  host,
  theme,
  query,
  change,
  message,
  select,
}: Omit<Props, "params"> & {
  query: string;
  change: (s: string) => void;
  message: string;
  select: (id: string) => void;
}) {
  const c = theme.colors;
  const search = useRpc(chatMentionSearch);
  const run = useRef(search);
  run.current = search;
  const [attempt, retry] = useState(0);
  const [result, store] = useState<{
    query: string;
    items: Result[];
    incomplete?: boolean;
    error?: boolean;
  }>();
  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        void run
          .current({ query: query.trim() })
          .then((data) => {
            if (current) store({ query, ...data });
          })
          .catch(() => {
            if (current) store({ query, items: [], error: true });
          });
      },
      query ? 250 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, attempt]);
  const page = result?.query === query ? result : undefined;
  // Keep the shared mention index active-only. Read an archive only after
  // the owner explicitly opens an exact ID on the selected host.
  const id = query.trim().toLowerCase();
  const byId = exactId.test(id) && page && !page.items.some((row) => row.id === id);
  return (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        alignSelf: "center",
        width: "100%",
        maxWidth: 760,
        padding: 16,
        gap: 12,
      }}
    >
      <Text style={{ color: c.foreground, fontSize: 18, fontWeight: "600" }}>Continue a conversation</Text>
      <Meta theme={theme}>
        Search chats on {host.label}. Paste a full Paseo chat ID to read an archived chat.
      </Meta>
      {message ? <Meta theme={theme}>{message}</Meta> : null}
      <TextInput
        value={query}
        onChangeText={change}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={200}
        accessibilityLabel="Search by title or Paseo chat ID"
        placeholder="Search by title or Paseo chat ID"
        placeholderTextColor={c.foregroundMuted}
        style={{
          borderRadius: 10,
          borderWidth: 1,
          borderColor: c.border,
          color: c.foreground,
          paddingHorizontal: 12,
          minHeight: 44,
        }}
      />
      {byId && <Button theme={theme} label="Open by ID" onPress={() => select(id)} />}
      {!page ? (
        <Meta theme={theme}>Finding chats…</Meta>
      ) : page.error ? (
        <Button
          theme={theme}
          label="Retry search"
          onPress={() => {
            store(undefined);
            retry((n) => n + 1);
          }}
        />
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
          {!byId && !page.items.length && <Meta theme={theme}>No matching chats on this host.</Meta>}
          {page.items.map((row) => (
            <Pressable
              key={row.id}
              accessibilityRole="button"
              accessibilityLabel={row.title + " · " + row.id}
              onPress={() => select(row.id)}
              style={({ pressed }) => ({
                gap: 4,
                paddingVertical: 12,
                paddingHorizontal: 8,
                borderBottomWidth: 1,
                borderColor: c.border,
                backgroundColor: pressed ? c.surface2 : c.surface1,
              })}
            >
              <Text numberOfLines={2} style={{ fontSize: 15, fontWeight: "500", color: c.foreground }}>
                {row.title}
              </Text>
              <Text numberOfLines={1} style={{ fontSize: 12, color: c.foregroundMuted }}>
                {row.id}
              </Text>
            </Pressable>
          ))}
          {page.incomplete && (
            <View style={{ paddingVertical: 12 }}>
              <Meta theme={theme}>
                Showing recent matches. Paste a full Paseo chat ID to find an older chat.
              </Meta>
            </View>
          )}
        </ScrollView>
      )}
    </View>
  );
}
