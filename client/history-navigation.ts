import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { Ref } from "./sidebar-hierarchy";
import type { ViewProps } from "./sidebar-sdk";
import { historyRoute } from "../shared/history-route";

type Client = Pick<PluginClientContext, "openPanel" | "rpc">;
const historyClientsKey = Symbol.for("daemon-link.history.clients");
const root = globalThis as typeof globalThis & { [historyClientsKey]?: Map<string, Client> };
const clients = (root[historyClientsKey] ??= new Map<string, Client>());
export function bindHistoryHost(hostId: string, client: Client) {
  clients.set(hostId, client);
  return () => {
    if (clients.get(hostId) === client) clients.delete(hostId);
  };
}

export function openHistory(view: ViewProps, agent: Ref<"agent">, workspace: Ref<"workspace">) {
  const client = clients.get(agent.hostId);
  if (agent.hostId !== workspace.hostId || !client) throw Error("This chat’s host is unavailable.");
  client.openPanel("paged-chat", { agentId: agent.id, workspaceId: workspace.id, location: "workspace" });
  view.dismiss?.();
}

// The sidebar is shared across installations. Never choose the currently
// selected host in place of the row's owning host.
let generation = 0;
export function cancelPendingOpen() {
  generation++;
}
export async function openSidebarChat(view: ViewProps, agent: Ref<"agent">, workspace: Ref<"workspace">) {
  const token = ++generation;
  const client = clients.get(agent.hostId);
  if (!client || workspace.hostId !== agent.hostId) return view.navigation.openAgent(agent);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let paged = false;
  try {
    const timeout = new Promise<{ paged: boolean }>((resolve) => {
      timer = setTimeout(() => resolve({ paged: false }), 1800);
    });
    paged = (
      await Promise.race([client.rpc(historyRoute, { agentId: agent.id, workspaceId: workspace.id }), timeout])
    ).paged;
  } catch {
    /* Older hosts still support the stock chat. */
  } finally {
    clearTimeout(timer);
  }
  if (generation !== token || clients.get(agent.hostId) !== client) return;
  if (paged) {
    try {
      return openHistory(view, agent, workspace);
    } catch {
      /* Let the stock host handle navigation. */
    }
  }
  view.navigation.openAgent(agent);
}
