import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { chatChains, type ChatChain } from "../shared/chat-flow";
import { flowClient, historyVersion, watchHistoryHosts } from "./history-navigation";
import type { Agent } from "./sidebar-sdk";
import { rowKey, type Group, type Ref } from "./sidebar-hierarchy";

export type Chain = { root: Ref<"agent">; active: Ref<"agent">; members: Ref<"agent">[] };
export type Chains = ReadonlyMap<string, Chain>;
const empty: Chains = new Map();
const prefix = "zerosub-from:";
const local = /^[a-zA-Z0-9_-]{1,128}$/;
export function continuationLabel(agent: Agent) {
  const from = agent.labels?.["zerosub.continued-from"];
  return from && local.test(from) && agent.provider?.split("/")[0] === "codex" ? [prefix + from] : [];
}

// No matching by title, time, project or provider session. The creation edge
// must resolve within the same visible workspace and be confirmed by ZeroSub.
export function chainCandidates(groups: readonly Group<"agent">[]) {
  const byHost = new Map<string, Map<string, { ref: Ref<"agent">; workspace: string; from?: string }>>();
  for (const g of groups) {
    if (!g.key.startsWith("workspace:")) continue;
    for (const ref of g.items) {
      let map = byHost.get(ref.hostId);
      if (!map) byHost.set(ref.hostId, (map = new Map()));
      map.set(ref.id, { ref, workspace: g.key });
    }
  }
  const ids = new Map<string, Set<string>>();
  for (const g of groups) {
    if (!g.key.startsWith(prefix)) continue;
    const id = g.key.slice(prefix.length);
    for (const ref of g.items) {
      const map = byHost.get(ref.hostId);
      const here = map?.get(ref.id),
        source = map?.get(id);
      if (!here || !source || source.workspace !== here.workspace || ref.id === id || !local.test(ref.id))
        continue;
      here.from = id;
      let set = ids.get(ref.hostId);
      if (!set) ids.set(ref.hostId, (set = new Set()));
      set.add(ref.id).add(id);
    }
  }
  const requests = [...ids].map(([host, values]) => [host, [...values].sort()] as const);
  return { byHost, signature: JSON.stringify(requests) };
}

type Reply = { host: string; chains: ChatChain[] };
export function indexChains(candidates: ReturnType<typeof chainCandidates>, replies: Reply[]): Chains {
  const result = new Map<string, Chain>();
  for (const { host, chains } of replies) {
    const map = candidates.byHost.get(host);
    if (!map) continue;
    for (const entry of chains) {
      const root = map.get(entry.root),
        active = map.get(entry.active);
      const ids = new Set(entry.members);
      if (!root || !active || ids.size < 2 || !ids.has(entry.root) || !ids.has(entry.active)) continue;
      const members: Ref<"agent">[] = [];
      for (const id of ids) {
        const item = map.get(id);
        if (!item || item.workspace !== root.workspace) break;
        let prev = item;
        const seen = new Set<string>();
        while (prev !== root && prev.from && ids.has(prev.from) && !seen.has(prev.ref.id)) {
          seen.add(prev.ref.id);
          const parent = map.get(prev.from);
          if (!parent) break;
          prev = parent;
        }
        if (prev !== root) break;
        members.push(item.ref);
      }
      if (members.length !== ids.size) continue;
      const chain = { root: root.ref, active: active.ref, members };
      for (const member of members) result.set(member.key, chain);
    }
  }
  return result;
}

export function useChatChains(groups: readonly Group<"agent">[]): Chains {
  const candidates = useMemo(() => chainCandidates(groups), [groups]);
  const { signature } = candidates;
  const version = useSyncExternalStore(watchHistoryHosts, historyVersion, historyVersion);
  const [state, set] = useState<{ version: number; replies: Reply[] }>();
  useEffect(() => {
    const requested = JSON.parse(signature) as [string, string[]][];
    if (!requested.length) return;
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      const replies = await Promise.all(
        requested.map(async ([host, ids]) => {
          const client = flowClient(host);
          if (client && ids.length <= 4096) {
            try {
              const result = await client.rpc(chatChains, { ids });
              if (Array.isArray(result?.chains)) return { host, chains: result.chains };
            } catch {
              /* Optional integration, including offline and older hosts. */
            }
          }
          return { host, chains: [] };
        }),
      );
      if (stopped) return;
      set((old) =>
        old?.version === version && JSON.stringify(old.replies) === JSON.stringify(replies)
          ? old
          : { version, replies },
      );
      // A switch back to an existing tab does not add a new label.
      timer = setTimeout(check, 5000);
    }
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [signature, version]);
  return useMemo(
    () => (state?.version === version ? indexChains(candidates, state.replies) : empty),
    [state, version, candidates],
  );
}

export function collapseTree<K extends "workspace" | "agent">(groups: readonly Group<K>[], chains: Chains) {
  if (!chains.size) return groups;
  const parent = new Map(
    [...chains.values()].flatMap((c) => c.members.map((m) => [rowKey(m), rowKey(c.root)] as const)),
  );
  return groups
    .filter((g) => !g.key.startsWith(prefix))
    .map((g) => ({
      ...g,
      key: parent.get(g.key) ?? g.key,
      items: g.items.filter(
        (r) => r.kind !== "agent" || !chains.has(r.key) || chains.get(r.key)?.root.key === r.key,
      ),
    }));
}
