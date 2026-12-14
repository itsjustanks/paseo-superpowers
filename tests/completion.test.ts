import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { completionSchema, type Completion } from "../shared/completion";
import { guideSession, registerCompletion } from "../server/completion";
import { CaptureIndex } from "../server/completion/captures";
import { exactTurn, inspectTurn, type TurnItem } from "../server/completion/turn";

const root = { id: "5feceea9-696e-46af-beb3-63d09280b070", workspaceId: "w", cwd: "/demo",
  parentAgentId: null as string | null, provider: "codex" };
const msg = (text: string) => ({ type: "assistant_message", text });
const visual = msg("![Phone · 390px](reviews/phone.png)");
const turn = { agent: root, turnId: "T1" };
const outcome = { kind: "completed" };
const shell = { type: "tool_call", callId: "test", status: "completed", detail: { type: "shell", command: "npm test", exitCode: 0 } };

function setup() {
  const events = new Map<string, (...args: any[]) => any>();
  const settings = { reports: "work", guidance: true };
  const server = {
    registerSettings: () => ({ read: async () => ({ status: "ready", values: settings }) }),
    handle: (rpc: {name: string}, fn: () => void) => events.set(rpc.name, fn),
    on(key: string, fn: () => void) { events.set(key, fn); return () => events.delete(key); },
    addHook(key: string, fn: () => void) { return this.on(key, fn); },
  } as any;
  const rows: TurnItem[] = [visual, shell, msg("Updated the form.")];
  const agent = { ...root, status: "idle", archivedAt: null as string | null, backgroundWork: { count: 0 } };
  const refetch = vi.fn(async () => ({ agentId: root.id, entries: rows.map(item => ({ item, turnId: "T1" })) }));
  const append = vi.fn(async (_row: {data: Completion;id:string}) => ({}));
  const refresh = vi.fn(async () => ({ agent }));
  const api = { agents: { ref: () => ({ timeline: { refetch, append }, refresh }) } };
  const load = vi.fn(async () => ({ uri: "data:image/png;base64,AA==", aspectRatio: 1.5 }));
  const close = registerCompletion(server as PluginServerContext, new CaptureIndex(load));
  const emit = (name:string, value:unknown) => events.get("agent."+name)?.(value,{paseo:api});
  const end = (event:object={}) => emit("turn_ended",{...turn,outcome,...event});
  const report = () => completionSchema.parse(append.mock.calls.at(-1)?.[0].data);
  return { events, close, emit, end, rows, agent, settings, refetch, append, refresh, load, report };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const settle = () => vi.advanceTimersByTimeAsync(1600);

describe("provider-independent completion", () => {
  it.each(["claude", "codex", "opencode", "pi", "custom-acp"])("summarizes %s once after the final check", async provider => {
    const f = setup();
    const event = { ...turn, agent: { ...root, provider } };
    f.emit("turn_started", event);
    await f.end(event);
    await f.end(event);
    expect(f.append).not.toHaveBeenCalled();
    await settle();
    expect(f.refetch).toHaveBeenCalledWith({ direction:"tail",limit:40,wholeTurns:false,projection:"projected" });
    expect(f.report()).toMatchObject({summary:"Updated the form.",visual:true,checks:{passed:1},captures:[{label:"Phone · 390px",aspectRatio:1.5}]});
    expect(JSON.stringify(f.report())).not.toMatch(/data:image|reviews\/phone|npm test/);
    await f.end(event); await settle();
    expect(f.append).toHaveBeenCalledTimes(1);
    f.close();
  });
  it("supports old hosts with a turn-local inline timeline", async () => {
    const f=setup(); await f.end({timeline:[shell,msg("done")]}); await settle();
    expect(f.report().summary).toBe("done");
    expect(f.refetch).not.toHaveBeenCalled();
  });
  it("holds the card open through worker failures and background jobs without claiming success", async () => {
    const f=setup();
    f.emit("turn_started", turn);
    const child = {agent:{ ...root, id:"child",parentAgentId:root.id },turnId:"C"};
    f.emit("turn_started", child);
    f.agent.backgroundWork.count=1;
    await f.end(); await settle();
    expect(f.report()).toMatchObject({workers:{active:1},background:1,watching:true});
    await f.end({...child,outcome:{kind:"failed"}});
    await settle();
    expect(f.report()).toMatchObject({workers:{active:0,failed:1},watching:true});
    f.agent.backgroundWork.count=0;
    await vi.advanceTimersByTimeAsync(15500);
    expect(f.report()).toMatchObject({workers:{failed:1},watching:false});
    expect(new Set(f.append.mock.calls.map(([r])=>r.id)).size).toBe(1);
    expect(f.load).toHaveBeenCalledTimes(1);
  });
  it.each(["failed","canceled"])("retains %s status even with a positive last message", async kind => {
    const f=setup(); await f.end({outcome:{kind},timeline:[msg("Finished")]}); await settle();
    expect(f.report().outcome).toBe(kind);
  });
  it("ignores ordinary chat, hidden helpers, stale turns and missing turn IDs", async () => {
    const f=setup();
    await f.end({turnId:null});
    await f.end({agent:{...root,background:true}});
    await f.end({timeline:[msg("Hello")]});
    await f.end({turnId:"T2"});
    await settle();
    expect(f.append).not.toHaveBeenCalled();
    expect(f.load).not.toHaveBeenCalled();
    expect(exactTurn({agentId:"other",entries:[]},root.id,"T1")).toBeNull();
    expect(exactTurn({agentId:root.id,entries:[{turnId:"T1",item:visual},{turnId:"T2",item:msg("new")}]},root.id,"T1")).toBeNull();
  });
  it.each(["archive","new","dispose","disable"])("stops pending work on %s", async action => {
    const f=setup(); await f.end();
    if (action==="archive") f.emit("archived",turn);
    if (action==="new") f.emit("turn_started",{...turn,turnId:"T2"});
    if (action==="dispose") f.close();
    if (action==="disable") f.settings.reports="off";
    await settle();
    expect(f.append).not.toHaveBeenCalled();
  });
  it("gates modes before work, ignores nonvisual turns in visual mode",async()=>{
    const f=setup(); f.settings.reports="off";
    await f.end(); expect(f.refetch).not.toHaveBeenCalled();
    f.settings.reports="visual";await f.end({turnId:"T2",timeline:[shell]});await settle();
    expect(f.append).not.toHaveBeenCalled();
  });
  it("never reuses a changed capture or serves another chat",async()=>{
    const f=setup();await f.end();await settle();
    const read=f.events.get("daemon-link.completion.capture")!;
    const input={agentId:root.id,id:f.report().captures[0].id};
    await expect(read(input)).resolves.toHaveProperty("uri");
    await expect(read({...input,agentId:"foreign"})).rejects.toThrow();
    f.load.mockResolvedValue({uri:"changed", aspectRatio: 1.5});
    await expect(read(input)).rejects.toThrow();
    f.close();
    await expect(read(input)).rejects.toThrow();
  });
  it("marks captures unavailable instead of following external or unscoped paths",async()=>{
    const f=setup();f.load.mockRejectedValue(Error("not found"));
    await f.end({timeline:[visual,msg("![X](https://example.test/photo.png) ![Y](reviews/../other.png)")]});
    await settle();
    expect(f.report()).toMatchObject({captures:[],unavailable:3});
    expect(f.load).toHaveBeenCalledTimes(1);
  });
  it("never turns a missing exit code into a pass or counts streaming calls twice",()=>{
    const details=inspectTurn([{...shell,status:"running"},shell,{...shell,callId:"bad",detail:{...shell.detail,exitCode:1}},
      {...shell,callId:"unknown",detail:{...shell.detail,exitCode:null}},{type:"todo",items:[{completed:false},{completed:true}]}]);
    expect(details).toMatchObject({checks:{passed:1,failed:1,unknown:1},openTasks:1});
  });
  it("extracts authored compare pairs only, excludes tools and reasoning, and masks secrets",()=>{
    const details=inspectTurn([{type:"reasoning",text:visual.text},{type:"user_message",text:visual.text},
      msg("```paseo-compare\n"+JSON.stringify({before:"reviews/a.png",after:"reviews/b.png"})+"\n```"),
      msg("```md\n"+visual.text+"\n```\nChanged password=FOOBAR_SECRET_EXAMPLE")]);
    expect(details.images.map(x=>x.path)).toEqual(["reviews/a.png","reviews/b.png"]);
    expect(details.summary).not.toContain("FOOBAR_SECRET_EXAMPLE");
  });
  it("applies launch-only guidance once, respects opt-out and skips history",async()=>{
    const f=setup(); const open=f.events.get("agent.open.before")!;
    const request={agentId:"a",purpose:"interactive",appendSystemPrompt:["owner"],tools:["previous"]};
    const enhanced=await open({request});
    expect(enhanced.appendSystemPrompt[1]).toContain("invoke the file by path");
    expect(enhanced.tools).toEqual(["previous"]);
    expect(enhanced.appendSystemPrompt).toHaveLength(2);
    expect(enhanced.appendSystemPrompt[1]).toContain("continue independent work and recheck the target commit");
    expect(enhanced.appendSystemPrompt[1]).toContain("Never bypass required checks or reviews");
    expect(request.appendSystemPrompt).toEqual(["owner"]);
    for(const next of [enhanced,{...request,background:true},{...request,untrusted:true},{...request,purpose:"history"}]) expect(guideSession(next)).toBeUndefined();
    f.settings.guidance=false;
    expect(await open({request})).toBeUndefined();
  });
});

describe("turn attribution and conservative evidence", () => {
  it("uses the scoped request on failure and discards a trailing anonymous error", async () => {
    const request = { type: "user_message", text: "Review the diff" };
    const entries = [{ turnId: "T1", item: request }, { item: visual }];
    expect(exactTurn({ agentId: root.id, entries }, root.id, "T1")).toEqual([request]);
    expect(exactTurn({ agentId: root.id, entries: [...entries, { item: request }] }, root.id, "T1")).toBeNull();
    expect(inspectTurn([request])).toMatchObject({ work: true, summary: "", images: [] });
  });

  it.each(["echo npm test", "npm test || true", "npm test; exit 0", "npm test | tee log", "npm test &"])(
    "never claims pass for %s", command => {
      expect(inspectTurn([{ ...shell, detail: { ...shell.detail, command } }]).checks.passed).toBe(0);
    });

  it("rejects late child callbacks from a previous worker turn", async () => {
    const f = setup();
    f.emit("turn_started", turn);
    const child = { agent: { ...root, id: "child", parentAgentId: root.id }, turnId: "C" };
    f.emit("turn_started", child);
    f.emit("turn_started", { ...child, turnId: "D" });
    await f.end(child);
    await f.end();
    await settle();
    expect(f.report().workers).toMatchObject({ active: 1, finished: 0 });
    f.emit("closed", child);
    await settle();
    expect(f.report().workers).toMatchObject({ active: 0, canceled: 1 });
    f.close();
  });

  it("abandons a pending report when the refreshed chat has a newer turn", async () => {
    const f = setup();
    await f.end();
    Object.assign(f.agent, { activeTurn: { turnId: "next" } });
    await settle();
    expect(f.append).not.toHaveBeenCalled();
  });

  it("finishes an overdue watch as partial and retries an uncertain append with one ID", async () => {
    const f = setup();
    f.agent.backgroundWork.count = 1;
    f.append.mockRejectedValueOnce(Error("uncertain"));
    await f.end();
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.report().watching).toBe(true);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await vi.advanceTimersByTimeAsync(16000);
    expect(f.report()).toMatchObject({ watching: false, incomplete: true });
    expect(new Set(f.append.mock.calls.map(([entry]) => entry.id)).size).toBe(1);
    expect(f.append).toHaveBeenCalledTimes(3);
    f.close();
  });
});

it("registers safely and leaves automation off when the host returns no settings handle", async () => {
  const callbacks = new Map<string, (...args: any[]) => unknown>();
  function register(name: string, fn: (...args: any[]) => unknown) {
    callbacks.set(name, fn);
    return () => callbacks.delete(name);
  }
  const close = registerCompletion({
    registerSettings: () => undefined,
    on: register, addHook: register, handle: () => {},
  } as unknown as PluginServerContext);
  expect(await callbacks.get("agent.open.before")!({ request: {agentId:"a", purpose:"interactive"} })).toBeUndefined();
  const ref=vi.fn();
  await callbacks.get("agent.turn_ended")!({...turn,outcome},{paseo:{agents:{ref}}});
  expect(ref).not.toHaveBeenCalled();
  close();
});
