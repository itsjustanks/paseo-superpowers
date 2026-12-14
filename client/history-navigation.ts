import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { Ref } from "./sidebar-hierarchy";
import type { ViewProps } from "./sidebar-sdk";
import { historyRoute } from "../shared/history-route";

type Client = Pick<PluginClientContext, "openPanel" | "rpc"> &
  Partial<Pick<PluginClientContext, "openScreen">> & {
    workspaceLayout?(id: string): {
      get(): {
        focusedTabId: string | null;
        tabs: readonly { id: string; panelId: string; params: { readonly agentId?: unknown } }[];
      };
    };
  };
const historyClientsKey = Symbol.for("daemon-link.history.clients");
const root = globalThis as typeof globalThis & { [historyClientsKey]?: Map<string, Client> };
const clients = (root[historyClientsKey] ??= new Map<string, Client>());
export function bindHistoryHost(hostId: string, client: Client) {
  clients.set(hostId, client);
  return () => {
    if (clients.get(hostId) === client) clients.delete(hostId);
  };
}

export const resumeScreenId = "resume-chat";
export function resumeLocation(hostId: string, agentId: string, workspaceId: string) {
  return { screenId: resumeScreenId, params: { hostId, agentId, workspaceId } };
}

function reveal(client: Client, view: ViewProps, agentId: string, workspace: Ref<"workspace">) {
  // A standalone screen does not need an already mounted agent pane, or a
  // workspace whose restored tabs have finished loading.
  if (client.openScreen) client.openScreen(resumeLocation(workspace.hostId, agentId, workspace.id));
  else client.openPanel("paged-chat", { agentId, workspaceId: workspace.id, location: "workspace" });
  view.dismiss?.();
}

export function openHistory(view: ViewProps, agent: Ref<"agent">, workspace: Ref<"workspace">) {
  const client = clients.get(agent.hostId);
  if (agent.hostId !== workspace.hostId || !client) throw Error("This chat’s host is unavailable.");
  reveal(client, view, agent.id, workspace);
}

// The sidebar is shared across installations. Never choose the currently
// selected host in place of the row's owning host.
let generation = 0;
export function cancelPendingOpen() {
  generation++;
}

function restoredChat(client: Client, workspaceId: string) {
  try {
    const layout = client.workspaceLayout?.(workspaceId).get();
    const tab = layout?.tabs.find((item) => item.id === layout.focusedTabId);
    const id = tab?.params.agentId;
    if (tab?.panelId === "paseo/agent" && typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) return id;
  } catch {
    // Older clients and workspaces not yet present in local state.
  }
}

export function openSidebarWorkspace(view: ViewProps, workspace: Ref<"workspace">) {
  const client = clients.get(workspace.hostId);
  const id = client && restoredChat(client, workspace.id);
  const normal = () => view.navigation.openWorkspace(workspace);
  if (!id) {
    cancelPendingOpen();
    return normal();
  }
  return route(view, workspace, id, normal, true);
}

export function openSidebarChat(view: ViewProps, agent: Ref<"agent">, workspace: Ref<"workspace">) {
  if (workspace.hostId !== agent.hostId) {
    cancelPendingOpen();
    return view.navigation.openAgent(agent);
  }
  return route(view, workspace, agent.id, () => view.navigation.openAgent(agent), false);
}

async function route(
  view: ViewProps,
  workspace: Ref<"workspace">,
  agentId: string,
  normal: () => void,
  restoring: boolean,
) {
  const token = ++generation;
  const client = clients.get(workspace.hostId);
  if (!client) return normal();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let paged = false;
  try {
    const timeout = new Promise<{ paged: boolean }>((resolve) => {
      timer = setTimeout(() => resolve({ paged: false }), 1800);
    });
    paged = (await Promise.race([client.rpc(historyRoute, { agentId, workspaceId: workspace.id }), timeout]))
      .paged;
  } catch {
    /* Older hosts still support the stock chat. */
  } finally {
    clearTimeout(timer);
  }
  if (generation !== token || clients.get(workspace.hostId) !== client) return;
  if (paged && (!restoring || restoredChat(client, workspace.id) === agentId)) {
    try {
      return reveal(client, view, agentId, workspace);
    } catch {
      /* Let the stock host handle navigation. */
    }
  }
  normal();
}
