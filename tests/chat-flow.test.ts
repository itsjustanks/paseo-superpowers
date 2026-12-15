import { it, expect, vi } from "vitest";
import { openingMode, visibleChains, readChains } from "../server/chat-flow";
import { stackPages } from "../shared/history-stack";
import { bindHistoryHost, openSidebarTarget } from "../client/history-navigation";
import { chainCandidates, collapseTree, indexChains, continuationLabel } from "../client/chat-chains";
import { chatDirectory, workspaceOutline } from "../client/chat-sidebar-model";
import { rowKey, type Ref } from "../client/sidebar-hierarchy";
import type { ViewProps } from "../client/sidebar-sdk";
import { mkdtemp, symlink, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

function ref<K extends "agent" | "workspace">(kind: K, id: string, hostId = "one"): Ref<K> {
  return { kind, id, hostId, key: JSON.stringify([hostId, id]) };
}
const root = ref("agent", "r"),
  active = ref("agent", "a"),
  worker = ref("agent", "w"),
  peer = ref("agent", "a", "other"),
  ws = ref("workspace", "folder");
const members = { r: { accountId: "codex-1", email: "private" }, a: { accountId: "codex-2" } };
const record = { members, activeAgentId: "a" };
const chain = { members: ["r", "a"], root: "r", active: "a" };
const visible = new Set(["r", "a"]);
const groups = [
  { key: "activity", items: [root, active, worker, peer] },
  { key: rowKey(ws), items: [root, active, worker] },
  { key: "name:" + root.key, title: "Design", items: [root] },
  { key: "name:" + active.key, title: "Carry on", items: [active] },
  { key: "parent:" + active.key, items: [worker] },
  { key: "status:Working", items: [active] },
  { key: "zerosub-from:r", items: [active, peer] },
];
const links = indexChains(chainCandidates(groups), [{ host: "one", chains: [chain] }]);
it("uses only committed ZeroSub IDs, without exporting account information", async () => {
  const state = { continuations: { r: record } };
  expect(visibleChains(state, visible)).toEqual([chain]);
  expect(visibleChains(state, new Set(["a"]))).toEqual([]);
  const dir = await mkdtemp(join(tmpdir(), "chat-chains-"));
  try {
    expect(await readChains([...visible], dir)).toEqual([]);
    await mkdir(join(dir, "zerosub"));
    const src = join(dir, "source");
    await writeFile(src, JSON.stringify(state));
    await symlink(src, join(dir, "zerosub", "state.json"));
    expect(await readChains([...visible], dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it.each([
  null,
  {},
  { pending: {}, ...record },
  { ...record, activeAgentId: "outside" },
  { members: { r: members.r, a: members.r }, activeAgentId: "a" },
])("skips ambiguous state %o", (bad) => {
  expect(visibleChains({ continuations: { r: bad } }, visible)).toEqual([]);
});
it("requires a single owner and a real host-local label inside this workspace", () => {
  expect(visibleChains({ continuations: { r: record, x: record } }, visible)).toEqual([]);
  expect(links.has(peer.key)).toBe(false);
  expect(links.get(root.key)?.active).toBe(active);
  expect(indexChains(chainCandidates(groups.slice(0, -1)), [{ host: "one", chains: [chain] }]).size).toBe(0);
  const split = [...groups, { key: rowKey(ref("workspace", "elsewhere")), items: [active] }];
  expect(indexChains(chainCandidates(split), [{ host: "one", chains: [chain] }]).size).toBe(0);
  expect(continuationLabel({ labels: { "zerosub.continued-from": "r" }, provider: "codex" } as any)).toEqual([
    "zerosub-from:r",
  ]);
  expect(continuationLabel({ labels: { "zerosub.continued-from": "r" }, provider: "claude" } as any)).toEqual(
    [],
  );
});
it("keeps the primary row, children, child workspaces, active state and previous names searchable", () => {
  const child = ref("workspace", "child");
  const directory = chatDirectory(
    [
      { key: "project", items: [ws, child] },
      { key: "ws-agent:" + active.key, items: [child] },
    ],
    groups,
    [],
    links,
  );
  expect(directory.items.size).toBe(2);
  expect(directory.primary.has(root.key)).toBe(true);
  expect(directory.items.get(root.key)).toMatchObject({ title: "Design", status: "Working", ref: active });
  expect(directory.outlineLinks.get(rowKey(child))?.parent).toBe(root.key);
  expect(directory.links.get(worker.key)?.parent).toBe(root.key);
  expect(workspaceOutline(directory, "all", "Carry on", "Recent", new Map(), new Set()).firstMatch?.ref).toBe(
    active,
  );
  const rows = collapseTree(
    [
      { key: rowKey(ws), items: [root, active, worker] },
      { key: rowKey(active), items: [worker] },
    ],
    links,
  );
  expect(rows[0].items).toEqual([root, worker]);
  expect(rows[1].key).toBe(rowKey(root));
});
it("switches back to the original tab on reuse without making a new row", () => {
  const back = indexChains(chainCandidates(groups), [{ host: "one", chains: [{ ...chain, active: "r" }] }]);
  expect(back.get(active.key)?.active).toBe(root);
});
const agent = { id: "a", workspaceId: "folder" };
const cursor = (seq: number) => ({ seq, epoch: "x" });
function page(at: number, first = "tool_call") {
  return {
    agent,
    agentId: "a",
    epoch: "x",
    hasOlder: at > 1,
    startCursor: cursor(at),
    endCursor: cursor(at + 39),
    entries: Array.from({ length: 40 }, (_, i) => ({
      item: { type: i === 0 ? first : "tool_call" },
      seqStart: at + i,
      seqEnd: at + i,
    })),
  };
}
it("decides with small reads, never a whole turn or a sequence distance heuristic", async () => {
  const refetch = vi.fn().mockResolvedValueOnce(page(100)).mockResolvedValueOnce(page(60));
  expect(await openingMode({ refetch }, "a", "folder")).toBe("progressive");
  expect(refetch.mock.calls.map(([o]) => o)).toEqual([
    { direction: "tail", limit: 40, wholeTurns: false, projection: "projected" },
    { direction: "before", cursor: cursor(100), limit: 40, wholeTurns: false, projection: "projected" },
  ]);
  for (const first of [
    page(1),
    page(100000, "user_message"),
    { ...page(100), agent: { ...agent, workspaceId: "wrong" } },
  ]) {
    expect(await openingMode({ refetch: vi.fn().mockResolvedValueOnce(first) }, "a", "folder")).toBe(
      "native",
    );
  }
  const short = vi.fn().mockResolvedValueOnce(page(99999)).mockResolvedValueOnce(page(99959, "user_message"));
  expect(await openingMode({ refetch: short }, "a", "folder")).toBe("native");
  const huge = page(1, "x".repeat(600000));
  expect(await openingMode({ refetch: vi.fn().mockResolvedValue(huge) }, "a", "folder")).toBe("progressive");
});
it("bounds rolling history, can reverse eviction, and rejects stale windows", () => {
  let pages = [page(281)];
  for (let i = 6; i >= 0; i--)
    pages = stackPages(pages, page(1 + i * 40), { direction: "before", cursor: pages[0].startCursor });
  expect(pages.map((p) => p.startCursor.seq)).toEqual([1, 41, 81, 121, 161, 201]);
  expect(
    stackPages(pages, page(241), { direction: "after", cursor: cursor(240) }).map((p) => p.startCursor.seq),
  ).toEqual([41, 81, 121, 161, 201, 241]);
  expect(() => stackPages(pages, page(241), { direction: "after", cursor: cursor(230) })).toThrow(
    /history changed/,
  );
});
function fixture() {
  const open = vi.fn(),
    openScreen = vi.fn(),
    openPanel = vi.fn(),
    rpc = vi.fn().mockResolvedValue({ mode: "progressive" });
  const layout = {
    get: () => ({ focusedTabId: "t", tabs: [{ id: "t", panelId: "paseo/agent", params: { agentId: "a" } }] }),
    open,
  };
  const client = { openScreen, openPanel, rpc, paseo: {}, workspaceLayout: () => layout };
  const navigation = { openAgent: vi.fn(), openWorkspace: vi.fn() };
  const release = bindHistoryHost("one", client);
  const view = { navigation } as unknown as ViewProps;
  return { view, client, open, release, ...navigation };
}
it("reveals the agent panel before navigating, with no Resume screen", async () => {
  const f = fixture();
  try {
    for (const target of [active, undefined]) {
      openSidebarTarget(f.view, ws, target);
      await Promise.resolve();
      expect(f.open).toHaveBeenCalledWith({ panelId: "conversation", params: { agentId: "a" } });
      expect(f.openWorkspace).toHaveBeenCalledWith(ws);
    }
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.client.openScreen).not.toHaveBeenCalled();
    expect(f.openAgent).not.toHaveBeenCalled();
  } finally {
    f.release();
  }
});
it("does not steal focus on late responses, plugin disposal, or a newer native click", async () => {
  const f = fixture();
  try {
    openSidebarTarget(f.view, ws, active);
    openSidebarTarget(f.view, ws, root, { native: true });
    await Promise.resolve();
    expect(f.openAgent).toHaveBeenCalledWith(root);
    expect(f.open).not.toHaveBeenCalled();
    openSidebarTarget(f.view, ws, active);
    f.release();
    await Promise.resolve();
    expect(f.open).not.toHaveBeenCalled();
  } finally {
    f.release();
  }
});
it("opens natively on old contracts, stale panels, errors and explicit requests", async () => {
  const f = fixture();
  try {
    f.client.rpc.mockResolvedValueOnce({ paged: true }).mockRejectedValueOnce(Error("offline"));
    f.open.mockImplementation(() => {
      throw Error("missing panel");
    });
    for (let i = 0; i < 3; i++) {
      openSidebarTarget(f.view, ws, active);
      await Promise.resolve();
    }
    openSidebarTarget(f.view, ws, active, { native: true });
    expect(f.openAgent).toHaveBeenCalledTimes(4);
    expect(f.client.rpc).toHaveBeenCalledTimes(3);
  } finally {
    f.release();
  }
});
it("follows the current account from a restored native workspace without touching other hosts", async () => {
  const f = fixture();
  try {
    const back = indexChains(chainCandidates(groups), [{ host: "one", chains: [{ ...chain, active: "r" }] }]);
    f.client.rpc.mockResolvedValueOnce({ mode: "native" });
    openSidebarTarget(f.view, ws, undefined, { chains: back });
    await Promise.resolve();
    expect(f.openAgent).toHaveBeenCalledWith(root);
    expect(f.openWorkspace).not.toHaveBeenCalled();
    openSidebarTarget(f.view, ref("workspace", "folder", "elsewhere"), undefined, { chains: back });
    expect(f.openWorkspace).toHaveBeenCalledTimes(1);
    expect(f.client.rpc).toHaveBeenCalledTimes(1);
  } finally {
    f.release();
  }
});
it("times out once without a late panel or a second read mark", async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    let resolve!: (v: { mode: string }) => void;
    f.client.rpc.mockReturnValueOnce(
      new Promise((yes) => {
        resolve = yes;
      }),
    );
    const onOpen = vi.fn();
    openSidebarTarget(f.view, ws, active, { onOpen });
    expect(onOpen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1250);
    resolve({ mode: "progressive" });
    await Promise.resolve();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(f.openAgent).toHaveBeenCalledOnce();
    expect(f.open).not.toHaveBeenCalled();
  } finally {
    f.release();
    vi.useRealTimers();
  }
});

it("opens a linked projected tail progressively even when a short request expands past its limit", async () => {
  const wide = {
    ...page(1000),
    entries: [...page(1000).entries, ...page(1040).entries.slice(0, 12)],
    endCursor: cursor(1051),
  };
  const refetch = vi.fn().mockResolvedValue(wide);
  expect(await openingMode({ refetch }, "a", "folder")).toBe("progressive");
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(refetch.mock.calls[0][0]).toMatchObject({ limit: 40, wholeTurns: false });
  const wrong = { ...wide, agent: { ...agent, workspaceId: "different" } };
  expect(await openingMode({ refetch: vi.fn().mockResolvedValue(wrong) }, "a", "folder")).toBe("native");
  let pages = [wide];
  for (let i = 1; i <= 5; i++) {
    const older = page(1000 - i * 40);
    pages = stackPages(pages, older, { direction: "before", cursor: pages[0].startCursor });
  }
  expect(pages.flatMap((p) => p.entries)).toHaveLength(200);
  expect(pages.at(-1)).not.toBe(wide);
});

it("does not mistake steering within one provider turn or nonadjacent IDs for a turn boundary", async () => {
  const probe = (tail: unknown, prior: unknown) =>
    openingMode({ refetch: vi.fn().mockResolvedValueOnce(tail).mockResolvedValueOnce(prior) }, "a", "folder");
  const canonical = (at: number, id: string, first?: string) => {
    const p = page(at, first);
    return { ...p, entries: p.entries.map(row => ({ ...row, turnId: id })) };
  };
  expect(await probe(canonical(100, "b", "user_message"), canonical(60, "b"))).toBe("progressive");
  expect(await probe(canonical(100, "b"), canonical(60, "b", "user_message"))).toBe("progressive");
  expect(await probe(canonical(100, "b"), canonical(60, "a"))).toBe("native");
  const gap = page(60);
  Object.assign(gap.entries[0], { turnId: "a" });
  expect(await probe(canonical(100, "b"), gap)).toBe("progressive");
});
