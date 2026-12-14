import type { PluginServerContext } from "@getpaseo/plugin/server";
import { historyRoute } from "../shared/history-route";

// Clients running 0.42.1–0.42.3 consult this RPC before opening a chat.
// Keep them on native navigation as well, without reading any history.
export function registerHistoryRoute(server: PluginServerContext) {
  server.handle(historyRoute, async () => ({ paged: false }));
}
