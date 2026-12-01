import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AgentikApi, TaskSummary } from "../api/types";
import { ChatChanges } from "./ChatChanges";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shows captured changes with the original response number and retries failures", async () => {
 const host=document.createElement("div"); document.body.append(host); const root=createRoot(host);
 let failed=true;
 const api={getResult:vi.fn(async (_id:string,id:string)=>failed?{ok:false,error:{message:"offline"}}:{ok:true,value:{taskId:id,diff:id==="second"?"--- a/a.txt\n+++ b/a.txt\n-old\n+new\n":null,changes:id==="second"?[{path:"a.txt",additions:1,deletions:1}]:[],diffTruncated:false,changesSource:id==="second"?"workspace":""}})} as unknown as AgentikApi;
 try {
  await act(async()=>root.render(<ChatChanges api={api} computerId="pc" tasks={[{id:"first",state:"succeeded"},{id:"second",state:"succeeded"}] as TaskSummary[]} />));
  expect(host.textContent).toContain("Some changes could not be loaded");
  failed=false;
  await act(async()=>[...host.querySelectorAll("button")].find(b=>b.textContent==="Refresh changes")!.click());
  expect(host.textContent).toContain("Response 2");
  expect(host.textContent).toContain("a.txt");
  expect(host.textContent).toContain("simultaneous edits");
  expect(host.textContent).not.toContain("Some changes could not be loaded");
 } finally {act(()=>root.unmount());host.remove();}
});
