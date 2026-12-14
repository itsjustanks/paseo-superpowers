import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { Ref } from "./sidebar-hierarchy";
import type { ViewProps } from "./sidebar-sdk";

type Client = Pick<PluginClientContext, "openPanel"> & Partial<Pick<PluginClientContext, "openScreen">>;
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
