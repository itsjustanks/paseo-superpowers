import { homedir } from "node:os";
import { redactSecrets } from "../redaction";
import { transformVisualComparison } from "../../shared/visual-compare-message";
import { compareImageRpc } from "../../shared/visual-compare";

export type TurnItem = {
  type: string; text?: string; callId?: string; status?: string;
  items?: readonly { completed?: boolean; status?: string }[];
  detail?: { type: string; command?: string; exitCode?: number | null; filePath?: string };
};
type Entry = { item: TurnItem; turnId?: string | null; seqStart?: number };
export type TurnPage = { agentId: string; entries: readonly Entry[]; error?: unknown };

// Modern notifications contain IDs only. A later turn or unscoped history must never
// be used as a substitute, even when the participant and checkout are the same.
export function exactTurn(page: TurnPage, agentId: string, turnId: string): TurnItem[] | null {
  if (page.error || page.agentId !== agentId || !turnId) return null;
  const rows = page.entries.filter(row => row.item.type !== "plugin");
  // A failure can end in an unscoped error row. Ignore its text, but never
  // step back across an unscoped user request or another identified turn.
  const last = rows.slice().reverse().find(row => row.turnId || row.item.type === "user_message");
  if (last?.turnId !== turnId) return null;
  return rows.filter(row => row.turnId === turnId).map(row => row.item);
}

const visualTask = /\b(screenshots?|visual (?:review|recap|check|comparison)|before and after|mobile layout|ui (?:changes?|review|design|polish)|redesign|viewport|responsive|mockups?)\b/i;
const workRequest = /\b(?:review (?:the |this |my )?(?:code|changes|diff|pr|implementation)|run (?:the )?(?:tests|build|checks)|code review)\b/i;
const uiFile = /\.(?:tsx|jsx|vue|svelte|css|scss|html|swiftui)$/i;
const checkCommand = /^(?:(?:[\w]+=[\w./-]+|host-(?:build|test) --|npx|pnpm exec)\s+)*(?:[\w./-]+\/)?(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|typecheck|lint|build)|pytest|vitest|jest|tsc|eslint|node\s+--test|(?:cargo|go|dotnet|playwright)\s+test)(?:\s|$)/i;

export type Capture = { path: string; label: string };
function visibleText(text: string, limit: number) {
  return redactSecrets(text, homedir()).replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, limit);
}

// No filenames from tools, user messages, reasoning, copied examples or HTML.
function parseReply(text: string) {
  const captures: Capture[] = [];
  let unavailable = 0;
  const add = (path: string, label: string) => {
    const parsed = compareImageRpc.input.shape.path.safeParse(path.replace(/^\.paseo\/captures\//, "reviews/"));
    if (!parsed.success) { unavailable++; return; }
    captures.push({ path, label: visibleText(label, 90) || "Screen capture" });
  };
  const parts = transformVisualComparison({ item: { type: "assistant_message", text }, phase: "complete" })?.items[0]?.data ?? [{ text }];
  const lines: string[] = [];
  for (const part of parts) {
    if ("pair" in part) {
      add(part.pair.before, "Before · " + part.pair.title);
      add(part.pair.after, "After · " + part.pair.title);
      continue;
    }
    let fence = "";
    for (let line of part.text.split("\n")) {
      const mark = /^\s*([`~]{3,})/.exec(line)?.[1];
      if (mark && !fence) { fence = mark; continue; }
      if (fence) {
        if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = "";
        continue;
      }
      line = line.replace(/`[^`\n]*`/g, "").replace(/!\[([^\]\n]{0,300})\]\(([^)\n]{1,1024})\)/g, (_, label, path) => {
        add(path.trim().replace(/^<|>$/g, ""), label);
        return "";
      });
      const cleaned = line.replace(/\[([^\]]*)\]\([^)]+\)/g, "$1").replace(/^[#>* -]+|\*\*/g, "").trim();
      if (cleaned) lines.push(cleaned);
    }
  }
  return { captures, unavailable, summary: visibleText(lines.join(" "), 360) };
}

export function inspectTurn(items: readonly TurnItem[]) {
  const tools = new Map<string, TurnItem>();
  const images = new Map<string, Capture>();
  let requested = false, visual = false, summary = "", openTasks = 0, unavailable = 0;
  const incomplete = items.length > 512;
  for (const item of items.slice(-512)) {
    if (item.type === "user_message") {
      const request = item.text?.slice(0, 4000) ?? "";
      visual ||= visualTask.test(request);
      requested ||= workRequest.test(request);
    }
    if (item.type === "assistant_message" && item.text) {
      const parsed = parseReply(item.text.slice(0, 64000));
      if (parsed.summary) summary = parsed.summary;
      for (const capture of parsed.captures) {
        images.delete(capture.path);
        images.set(capture.path, capture);
        if (images.size > 4) images.delete(images.keys().next().value!);
      }
      unavailable += parsed.unavailable;
    }
    if (item.type === "todo") openTasks = item.items?.filter(t => !t.completed && t.status !== "completed").length ?? 0;
    if (item.type === "tool_call") tools.set(item.callId ?? String(tools.size), item);
  }
  const files = new Set<string>();
  const checks = { passed: 0, failed: 0, unknown: 0 };
  let toolFailures = 0, unresolved = 0, delegated = false;
  for (const { detail, status } of tools.values()) {
    if (detail?.type === "sub_agent") delegated = true;
    if (status === "running") unresolved++;
    if ((detail?.type === "edit" || detail?.type === "write") && detail.filePath && status === "completed") {
      files.add(detail.filePath);
      visual ||= uiFile.test(detail.filePath);
    }
    if (detail?.type === "shell" && detail.command && !/[;&|\n\r`$]/.test(detail.command) && checkCommand.test(detail.command.trim())) {
      if (status === "failed" || typeof detail.exitCode === "number" && detail.exitCode !== 0) checks.failed++;
      else if (status === "completed" && detail.exitCode === 0) checks.passed++;
      else checks.unknown++;
    } else if (status === "failed" || status === "canceled") toolFailures++;
  }
  visual ||= images.size > 0 || unavailable > 0;
  const work = requested || delegated || visual || files.size > 0 || Object.values(checks).some(Boolean) || toolFailures > 0 || openTasks > 0 || unresolved > 0;
  return { work, images: [...images.values()], summary, visual, edits: files.size, checks, toolFailures,
    openTasks, unavailable, incomplete: incomplete || unresolved > 0 };
}
