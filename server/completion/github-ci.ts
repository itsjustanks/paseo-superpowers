import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import type { TurnItem } from "./turn";

const exec = promisify(execFile);
export const commit = z.string().regex(/^[a-f0-9]{40}$/);
export const repository = z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i)
  .refine(value => ![".", ".."].includes(value.split("/")[1]!));
export type Target = { repo: string; sha: string; pr?: number };
export type CheckState = "waiting" | "passed" | "failed" | "obsolete" | "unavailable";
export const ciHint = "If GitHub checks block unfinished work, end with a separate line 'CI pending: <full 40-character HEAD SHA>'. Superpowers can resume this chat once for that commit. Never use this for finished work, a requested stop, or a human decision.";

const pending = /\b(?:CI|GitHub Actions|(?:required |PR )?checks)\b[^.\n]{0,40}\b(?:pending|queued|running|in progress|still failing|failed)\b|\b(?:waiting (?:on|for)|blocked (?:on|by)) (?:the )?(?:CI|GitHub Actions|(?:required |PR )?checks)\b/i;

// Only a final assistant handoff or a check backed by a real shell action.
// Never scan user examples, reasoning, tool output, or fetched check names.
export function handoff(rows: readonly TurnItem[]) {
  const reply = [...rows].reverse().find(item => item.type === "assistant_message")?.text?.trim().slice(-2400);
  if (!reply) return;
  const last = rows.filter(row => row.type === "user_message").at(-1)?.text ?? "";
  if (/\b(?:don't|do not|never) (?:resume|continue|follow up|retry|merge automatically)\b|\b(?:stop here|wait for (?:me|my approval))\b/i.test(last)) return;
  if (/\b(?:just report|status only|no follow[- ]?up|do not (?:act|fix)|don[’\x27]t (?:act|fix))\b/i.test(last) ||
      /\b(?:no further action|already merged|all (?:done|complete)|awaiting (?:your|manual)|needs? (?:your|manual) approval)\b/i.test(reply)) return;
  const marker = /(?:^|\n)CI pending: ([a-f0-9]{40})$/i.exec(reply);
  if (marker) return { sha: marker[1]!.toLowerCase() };
  if (!pending.test(reply)) return;
  for (const item of [...rows].reverse()) {
    const d = item.detail;
    if (item.type !== "tool_call" || d?.type !== "shell" || ![0, 1, 8].includes(d.exitCode ?? -1)) continue;
    const match = /^gh pr checks(?: (\d+))?(?: --[\w-]+)*$/.exec(d.command?.trim() ?? "");
    if (match) return match[1] ? { pr: Number(match[1]) } : {};
    if (/\s(?:--repo|-R)(?:=|\s)/.test(d.command ?? "")) continue;
    if (/^gh (?:run (?:watch|view|list)|pr (?:create|view))\b/.test(d.command ?? "") ||
        (d.exitCode === 0 && /^git push(?: |$)/.test(d.command ?? ""))) return {};
  }
}

export function originRepo(url: string) {
  const match = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)([^/]+\/[^/]+?)\/?$/i.exec(url.trim());
  return repository.parse(match?.[1]?.replace(/\.git$/i, ""));
}

export async function checkout(cwd: string): Promise<Target> {
  const git = async (...args: string[]) => (await exec("git", args, {
    cwd, timeout: 5000, maxBuffer: 8192, env: { HOME: homedir(), PATH: process.env.PATH, GIT_TERMINAL_PROMPT: "0" },
  })).stdout.trim();
  return { repo: originRepo(await git("remote", "get-url", "origin")), sha: commit.parse(await git("rev-parse", "--verify", "HEAD")) };
}

const checks = z.object({ total_count: z.number().int().nonnegative(), check_runs: z.array(z.object({
  head_sha: commit, status: z.string(), conclusion: z.string().nullable(),
})) });
const statuses = z.object({ sha: commit, total_count: z.number().int().nonnegative(), statuses: z.array(z.object({ state: z.string() })) });

export function checkState(sha: string, runs: unknown, combined: unknown): CheckState {
  const a = checks.safeParse(runs), b = statuses.safeParse(combined);
  if (!a.success || !b.success || b.data.sha !== sha || a.data.check_runs.some(r => r.head_sha !== sha)
    || a.data.total_count !== a.data.check_runs.length || b.data.total_count !== b.data.statuses.length) return "unavailable";
  if (!a.data.total_count && !b.data.total_count) return "waiting";
  if (a.data.check_runs.some(r => r.status !== "completed" || !r.conclusion)
    || b.data.statuses.some(s => s.state === "pending")) return "waiting";
  if (a.data.check_runs.some(r => !["success", "neutral", "skipped"].includes(r.conclusion!))
    || b.data.statuses.some(s => s.state !== "success")) return "failed";
  return a.data.check_runs.some(r => r.conclusion === "success") || b.data.statuses.length ? "passed" : "unavailable";
}

export async function inspectGitHub({ repo, sha, pr }: Target): Promise<CheckState> {
  const base = "repos/" + repository.parse(repo);
  const get = async (path: string) => {
    const { stdout } = await exec("gh", ["api", "--hostname", "github.com", base + path], {
      cwd: homedir(), timeout: 12_000, maxBuffer: 4_000_000, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    });
    return JSON.parse(stdout);
  };
  if (pr) {
    const pull = await get("/pulls/" + z.number().int().positive().parse(pr));
    if (pull.state !== "open" || pull.head?.sha !== sha || pull.head?.repo?.full_name?.toLowerCase() !== repo.toLowerCase()) return "obsolete";
  }
  const path = "/commits/" + commit.parse(sha);
  return checkState(sha, await get(path + "/check-runs?filter=latest&per_page=100"), await get(path + "/status?per_page=100"));
}
