import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCiWatch } from "../server/completion/ci";
import { handoff, checkState, originRepo, type CheckState } from "../server/completion/github-ci";
import type { PaseoApi } from "@getpaseo/client";

const sha = "a".repeat(40);
const target = { repo: "example/repo", sha };
const last = { type: "assistant_message", text: "Still waiting.\nCI pending: " + sha };
const checks = { type: "tool_call", detail: { type: "shell", command: "gh pr checks 24 --required", exitCode: 8 } };
const agent = { id:"root", cwd:"/fixture", workspaceId:"w", provider:"mock" };
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(),"ci-follow-"));
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); rmSync(directory, { recursive:true }); });

function fixture() {
  const send = vi.fn(async (_text:string,_delivery:{messageId:string}) => {});
  const enabled = vi.fn(async () => true);
  const readCheckout = vi.fn(async (_cwd:string) => target);
  const inspect = vi.fn(async ():Promise<CheckState> => "passed");
  const live: Record<string,unknown> = {...agent,status:"idle",pendingPermissions:[]};
  const queue: {items:unknown[]; held:boolean} = { items:[], held:false };
  const entries = [{turnId:"t",item:last}];
  const ref = {
    send, refresh: async () => ({agent:live}),
    timeline:{refetch:async()=>({agentId:agent.id,entries})},
    queue:{list:async()=>queue},
  };
  const api = {agents:{ref:()=>ref}} as unknown as PaseoApi;
  const create = () => createCiWatch(enabled,{directory,readCheckout,inspect});
  const watcher = create();
  return {send,enabled,inspect,watcher,create,api,live,queue,entries,readCheckout,
    start: () => watcher.observe(api,agent,"t",[last])};
}
const tick = (ms = 18_100) => vi.advanceTimersByTimeAsync(ms);

it("only recognizes an explicit assistant handoff or a corroborated final check", () => {
  const pending = { ...last, text:"The PR checks are pending." };
  expect(handoff([checks,pending])).toEqual({pr:24});
  expect(handoff([pending])).toBeUndefined();
  expect(handoff([last])).toEqual({sha});
  expect(handoff([checks,{...last,type:"user_message"}])).toBeUndefined();
  expect(handoff([{type:"user_message",text:"Stop here"},last])).toBeUndefined();
  expect(handoff([last,{...last,text:"All done."}])).toBeUndefined();
  expect(handoff([checks,{...last,text:"Checks failed. Awaiting your approval."}])).toBeUndefined();
});

it("binds origins to uncredentialed GitHub repositories",()=>{
  for (const url of ["git@github.com:example/repo.git","https://github.com/example/repo","ssh://git@github.com/example/repo.git"])
    expect(originRepo(url)).toBe(target.repo);
  for (const url of ["https://example.org/example/repo","https://user@github.com/example/repo","git@github.com:example/..","https://github.com/example/repo?x=1"])
    expect(()=>originRepo(url)).toThrow();
});

it("never treats empty, mixed, truncated or stale checks as a green build",()=>{
  const run={head_sha:sha,status:"completed",conclusion:"success"};
  const a={total_count:1,check_runs:[run]},b={sha,total_count:0,statuses:[]};
  expect(checkState(sha,a,b)).toBe("passed");
  expect(checkState(sha,{total_count:0,check_runs:[]},b)).toBe("waiting");
  expect(checkState(sha,{...a,total_count:2},b)).toBe("unavailable");
  expect(checkState(sha,a,{...b,sha:"b".repeat(40)})).toBe("unavailable");
  expect(checkState(sha,a,{...b,total_count:1,statuses:[{state:"pending"}]})).toBe("waiting");
  expect(checkState(sha,a,{...b,total_count:1,statuses:[{state:"error"}]})).toBe("failed");
  for (const conclusion of ["cancelled","failure","timed_out"])
    expect(checkState(sha,{...a,check_runs:[{...run,conclusion}]},b)).toBe("failed");
});

it.each(["passed","failed"] as const)("resumes exactly once after two consistent %s samples",async state=>{
  const f=fixture();
  f.inspect.mockResolvedValueOnce("waiting").mockResolvedValue(state);
  await Promise.all([f.start(),f.start()]);
  await tick(60_000);
  expect(f.send).not.toHaveBeenCalled();
  await tick();
  expect(f.send).toHaveBeenCalledWith(expect.stringContaining(state==="passed"?"continue the unfinished":"Investigate the failed"),{
    messageId:expect.any(String),activeTurnBehavior:"queue",
  });
  expect(f.send.mock.calls[0]![0]).toContain(sha);
  await f.start();
  await tick(6*3600_000);
  expect(f.send).toHaveBeenCalledTimes(1);
});

it.each(["archived","busy","human","child","queue","held","moved","provider","workspace","turn","sha","obsolete","disabled","off","close","expired","unknown"])("cancels or defers on %s",async reason=>{
  const f=fixture();
  await f.start();
  await tick(4000);
  if(reason==="archived") f.live.archivedAt="today";
  if(reason==="busy") f.live.activeTurn={};
  if(reason==="human") f.live.pendingPermissions=[{}];
  if(reason==="child") f.live.parentAgentId="other";
  if(reason==="queue") f.queue.items.push({});
  if(reason==="held") f.queue.held=true;
  if(reason==="moved") f.live.cwd="/other";
  if(reason==="provider") f.live.provider="other";
  if(reason==="workspace") f.live.workspaceId="other";
  if(reason==="turn") f.entries[0]!.turnId="newer";
  if(reason==="sha") f.readCheckout.mockResolvedValue({...target,sha:"b".repeat(40)});
  if(reason==="obsolete") f.inspect.mockResolvedValue("obsolete");
  if(reason==="disabled") f.enabled.mockResolvedValue(false);
  if(reason==="off") f.watcher.disable();
  if(reason==="close") f.watcher.cancel(agent.id);
  if(reason==="expired") vi.setSystemTime(Date.now()+7*3600_000);
  if(reason==="unknown") f.inspect.mockResolvedValue("unavailable");
  await tick(8*3600_000);
  expect(f.send).not.toHaveBeenCalled();
  expect(f.inspect.mock.calls.length).toBeLessThanOrEqual(7);
});

it("rebinds a pending watch after reload without replaying uncertain sends or persisting text",async()=>{
  const f=fixture();
  await f.start();
  f.watcher.dispose();
  expect(readFileSync(join(directory,"ci-watches.json"),"utf8")).not.toContain("Still waiting");
  f.send.mockRejectedValueOnce(new Error("lost acknowledgement"));
  const again=f.create(); again.bind(f.api);
  await tick(21_000);
  expect(f.send).toHaveBeenCalledTimes(1);
  again.dispose();
  const final=f.create();
  await final.observe(f.api,agent,"t",[last]);
  await tick();
  expect(f.send).toHaveBeenCalledTimes(1);
});

it("does not revive a canceled chat after slow checkout verification",async()=>{
  const f=fixture();
  const pending=f.start();
  f.watcher.cancel(agent.id);
  await pending; await tick();
  expect(f.inspect).not.toHaveBeenCalled();
});

it("stops after three automated commits and lets a genuine user message start new work",async()=>{
  const f=fixture();
  for (let i=0;i<5;i++) {
    const head=String(i).repeat(40);
    f.readCheckout.mockResolvedValue({...target,sha:head});
    const request = {type:"user_message",text:i===4?"Next request":f.send.mock.calls.at(-1)?.[0] ?? "First request"};
    await f.watcher.observe(f.api,agent,"t",[request,{...last,text:"CI pending: "+head}]);
    await tick();
    expect(f.send).toHaveBeenCalledTimes(i===4?4:Math.min(i+1,3));
  }
});

it("keeps human holds and other repos out of automatic handoffs",()=>{
  expect(handoff([{type:"user_message",text:"Status only"},last])).toBeUndefined();
  expect(handoff([{...checks,detail:{...checks.detail,command:"gh run view -R other/project"}},{ ...last,text:"CI still pending." }])).toBeUndefined();
  expect(handoff([{...last,text:"Awaiting your approval.\nCI pending: "+sha}])).toBeUndefined();
});

it("requires a matching head and enabled host before scheduling",async()=>{
  const f=fixture();
  f.readCheckout.mockResolvedValueOnce({...target,sha:"b".repeat(40)});
  await f.start();
  f.enabled.mockResolvedValue(false);
  await f.start();
  await tick();
  expect(f.inspect).not.toHaveBeenCalled();
});

it("backs off unchanged pending runs but still verifies a terminal result twice",async()=>{
  const f=fixture();
  f.inspect.mockResolvedValue("waiting");
  await f.start();
  await tick(3001);
  await tick(45000);
  expect(f.inspect).toHaveBeenCalledTimes(2);
  await tick(45000);
  expect(f.inspect).toHaveBeenCalledTimes(2);
  f.inspect.mockResolvedValue("passed");
  await tick(45000);
  expect(f.inspect).toHaveBeenCalledTimes(3);
  expect(f.send).not.toHaveBeenCalled();
  await tick(15000);
  expect(f.inspect).toHaveBeenCalledTimes(4);
  expect(f.send).toHaveBeenCalledOnce();
});
it("coalesces concurrent shell checks for the same commit without merging the watches",async()=>{
  const f=fixture();
  let release!:(state:CheckState)=>void;
  f.inspect.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  await f.start();
  await f.watcher.observe(f.api,{...agent,id:"another"},"t",[last]);
  await tick(3001);
  expect(f.inspect).toHaveBeenCalledOnce();
  release("waiting");
  await tick(1);
  expect(f.send).not.toHaveBeenCalled();
  f.watcher.cancel(agent.id);
  await tick(45000);
  expect(f.inspect).toHaveBeenCalledTimes(2);
  f.watcher.dispose();
});
