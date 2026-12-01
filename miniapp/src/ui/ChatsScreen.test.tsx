import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ChatsScreen } from "./ChatsScreen";
import type { AgentikApi, ConnectionState, ConversationSummary } from "../api/types";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => { container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });
async function setup(failSecond = false) {
 const rows: Record<string, ConversationSummary[]> = Object.fromEntries(["one", "two"].map(id => [id, [{ sessionId: id, projectId: "removed-folder", agent: "codex", title: id, latestState: "succeeded", turns: 1, updatedAt: 1 }]]));
 const clear = vi.fn(async (id: string) => {
  if (failSecond && id === "two") return { ok: false, error: { code: "busy", message: "Stop the active response first." } };
  rows[id] = []; return { ok: true, value: null };
 });
 const api = {
  listComputers: async () => ({ ok: true, value: ["one", "two", "offline"].map(id => ({ id, name: id, status: "online" })) }),
  connect: (id: string, callback: (s: ConnectionState) => void) => { if (id !== "offline") callback({ phase: "ready", computerName: id }); return () => undefined; },
  listConversations: async (id: string) => ({ ok: true, value: { conversations: rows[id], source: "computer", truncated: false, warning: null } }),
  clearHistory: clear,
 } as unknown as AgentikApi;
 await act(async () => root.render(<ChatsScreen api={api} now={() => 1000} onComputers={vi.fn()} onOpen={vi.fn()} onNew={vi.fn()} onSettings={vi.fn()} />));
 return clear;
}
async function click(label: string, dialog = false) {
 const scope = dialog ? document.body.querySelector('[role="dialog"]')! : container;
 const button = [...scope.querySelectorAll("button")].find(b => b.textContent === label);
 expect(button).toBeDefined(); await act(async () => button!.click());
}
it("requires confirmation and clears all connected computers including the final chat", async () => {
 const clear = await setup();
 await click("Clear all data"); expect(clear).not.toHaveBeenCalled();
 await click("Cancel", true); expect(clear).not.toHaveBeenCalled();
 await click("Clear all data"); await click("Clear all data", true);
 expect(clear.mock.calls.map(c => c[0])).toEqual(["one", "two"]);
 expect(document.body.querySelectorAll(".chat-item")).toHaveLength(0);
 expect(document.body.textContent).toContain("Start your first chat");
 expect(document.body.textContent).toContain("History deleted on one, two");
});
it("keeps failed computers visible and reports partial failures", async () => {
 const clear = await setup(true);
 await click("Clear all data"); await click("Clear all data", true);
 expect(clear).toHaveBeenCalledTimes(2);
 expect(document.body.querySelectorAll(".chat-item")).toHaveLength(1);
 expect(document.body.textContent).toContain("two: Stop the active response first.");
 expect(document.body.textContent).not.toContain("History deleted on");
});
it("renders history when the computer takes three seconds to answer", async () => {
 vi.useFakeTimers();
 try {
  const api = {
   listComputers: async () => ({ok:true,value:[{id:"pc",name:"PC",status:"online"}]}),
   connect: (_id:string, cb:(s:ConnectionState)=>void) => {cb({phase:"ready",computerName:"PC"});return ()=>undefined;},
   listConversations: () => new Promise(resolve => setTimeout(()=>resolve({ok:true,value:{conversations:[{sessionId:"s",projectId:"p",agent:"claude",title:"Slow chat",latestState:"succeeded",turns:1,updatedAt:1}],source:"computer",truncated:false,warning:null}}),3000))
  } as unknown as AgentikApi;
  await act(async()=>root.render(<ChatsScreen api={api} now={()=>1000} onComputers={vi.fn()} onOpen={vi.fn()} onNew={vi.fn()} onSettings={vi.fn()} />));
  for(let i=0;i<10;i++) await act(async()=>{ await vi.advanceTimersByTimeAsync(1000); });
  expect(document.body.textContent).toContain("Slow chat");
 } finally { vi.useRealTimers(); }
});
