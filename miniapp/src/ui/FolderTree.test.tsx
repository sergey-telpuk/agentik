import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FolderTree } from "./FolderTree";
import type { AgentikApi } from "../api/types";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("expands lazily and selects a nested folder by its full path", async () => {
 const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
 const browse = vi.fn(async (_id: string, path?: string) => ({ ok: true, value: path === "/home/projects" ? { path, parent: "/home", directories: [{ name: "agentik", path: "/home/projects/agentik" }] } : { path: "/home", parent: "/", directories: [{ name: "projects", path: "/home/projects" }] } }));
 const select = vi.fn();
 try {
  await act(async () => root.render(<FolderTree api={{ browse } as unknown as AgentikApi} computerId="pc" busy={false} onSelect={select} />));
  expect(browse).toHaveBeenCalledTimes(1); expect(host.textContent).not.toContain("agentik");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Expand projects"]')!.click());
  expect(browse).toHaveBeenLastCalledWith("pc", "/home/projects");
  await act(async () => host.querySelector<HTMLButtonElement>('[title="/home/projects/agentik"]')!.click());
  expect(select).toHaveBeenCalledWith("/home/projects/agentik");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Collapse projects"]')!.click());
  expect(host.textContent).not.toContain("agentik");
 } finally { act(() => root.unmount()); host.remove(); }
});
