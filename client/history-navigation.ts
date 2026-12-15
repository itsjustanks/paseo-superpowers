import type { Chains } from "./chat-chains";
import { chatOpening } from "../shared/chat-flow";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { Ref } from "./sidebar-hierarchy";
import type { ViewProps } from "./sidebar-sdk";

type Client = Pick<PluginClientContext, "openPanel"> & Partial<Pick<PluginClientContext, "openScreen">>;
const historyClientsKey = Symbol.for("daemon-link.history.clients");
const root = globalThis as typeof globalThis & { [historyClientsKey]?: Map<string, Client> };
const clients = (root[historyClientsKey] ??= new Map<string, Client>());
const listeners = new Set<() => void>();
let revision = 0;
export const historyVersion = () => revision;
export const watchHistoryHosts = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};
function notifyHosts() {
  revision++;
  for (const cb of listeners) cb();
}

export function bindHistoryHost(hostId: string, client: Client) {
  clients.set(hostId, client);
  notifyHosts();
  return () => {
    if (clients.get(hostId) === client) {
      clients.delete(hostId);
      notifyHosts();
    }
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
  cancelOpening();
  const client = clients.get(agent.hostId);
  if (agent.hostId !== workspace.hostId || !client) throw Error("This chat’s host is unavailable.");
  reveal(client, view, agent.id, workspace);
}

type Layout = {
  get(): {
    focusedTabId: string | null;
    tabs: readonly { id: string; panelId: string; params: Record<string, unknown> }[];
  };
  open(target: { panelId: string; params: { agentId: string } }): unknown;
};
type FlowClient = Client &
  Pick<PluginClientContext, "rpc"> & { workspaceLayout(workspaceId: string): Layout };

export function flowClient(hostId: string) {
  const client = clients.get(hostId) as FlowClient | undefined;
  if (typeof client?.workspaceLayout === "function" && typeof client.rpc === "function" && "paseo" in client)
    return client;
}

let generation = 0;
export function cancelOpening() {
  generation++;
}

function focused(client: FlowClient, workspace: Ref<"workspace">) {
  const layout = client.workspaceLayout(workspace.id).get();
  return layout.tabs.find((tab) => tab.id === layout.focusedTabId);
}

// Only Superpowers navigation uses this hint. Explicit recovery and native
// actions always win, even when an older click is still waiting on another host.
export function openSidebarTarget(
  view: ViewProps,
  workspace: Ref<"workspace">,
  agent?: Ref<"agent">,
  options: { native?: boolean; chains?: Chains; onOpen?(): void } = {},
) {
  const token = ++generation;
  let destination = agent;
  const normal = () => {
    if (destination) view.navigation.openAgent(destination);
    else view.navigation.openWorkspace(workspace);
    options.onOpen?.();
  };
  if (options.native || (agent && workspace.hostId !== agent.hostId)) return normal();
  const client = flowClient(workspace.hostId);
  if (!client) return normal();
  let restored: string | undefined;
  if (!agent) {
    try {
      const tab = focused(client, workspace);
      // Never replace a restored editor, terminal, or other plugin panel.
      if (tab?.panelId === "paseo/agent" && typeof tab.params.agentId === "string") {
        restored = tab.params.agentId;
        for (const chain of options.chains?.values() ?? []) {
          if (chain.root.hostId !== workspace.hostId || chain.active.id === restored) continue;
          if (chain.members.some((member) => member.id === restored)) {
            destination = chain.active;
            break;
          }
        }
      }
    } catch {
      /* Older clients can lack a layout. */
    }
  }
  const agentId = destination?.id ?? restored;
  if (!agentId) return normal();
  let settled = false;
  const finish = (progressive: boolean) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (token !== generation || client !== flowClient(workspace.hostId)) return;
    if (restored) {
      try {
        const tab = focused(client, workspace);
        if (tab?.panelId !== "paseo/agent" || tab.params.agentId !== restored) return;
      } catch {
        return view.navigation.openWorkspace(workspace);
      }
    }
    if (progressive) {
      try {
        client.workspaceLayout(workspace.id).open({ panelId: "conversation", params: { agentId } });
      } catch {
        return normal();
      }
      // Opening a panel only arranges the layout. Navigate once it is focused.
      view.navigation.openWorkspace(workspace);
      options.onOpen?.();
    } else normal();
  };
  const timer = setTimeout(() => finish(false), 1200);
  try {
    void client.rpc(chatOpening, { agentId, workspaceId: workspace.id }).then(
      (r) => finish(r?.mode === "progressive"),
      () => finish(false),
    );
  } catch {
    finish(false);
  }
}
