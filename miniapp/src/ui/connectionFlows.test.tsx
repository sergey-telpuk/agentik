import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentikApi, ConnectionState } from "../api/types";
import { StartChatScreen } from "./StartChatScreen";
import { ChatsScreen } from "./ChatsScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => { container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

function harness() {
 let onState: (state: ConnectionState) => void = () => undefined;
 const disconnect = vi.fn();
 const listProjects = vi.fn(async () => ({ ok: true, value: [] }));
 const api = {
  listComputers: async () => ({ ok: true, value: [{ id: "pc", name: "My computer", status: "online" }] }),
  connect: vi.fn((_id: string, callback: typeof onState) => { onState = callback; return disconnect; }),
  listProjects,
  browse: async () => ({ ok: true, value: { path: "/Users/demo", parent: "/Users", directories: [] } }),
  listAgents: async () => ({ ok: true, value: [] }),
 } as unknown as AgentikApi;
 return { api, disconnect, listProjects, emit: (state: ConnectionState) => onState(state) };
}

it("opens a new secure session before preparing a new chat without a project list and releases it on exit", async () => {
 const h = harness();
 await act(async () => { root.render(<StartChatScreen api={h.api} newRequestId={() => "r"} onStarted={vi.fn()} onComputers={vi.fn()} onBack={vi.fn()} />); });
 expect(h.api.connect).toHaveBeenCalled();
 expect(h.listProjects).not.toHaveBeenCalled();
 await act(async () => h.emit({ phase: "ready", computerName: "My computer" }));
 expect(h.listProjects).not.toHaveBeenCalled();
 expect(container.querySelector("textarea")).not.toBeNull();
 expect(container.textContent).toContain("Home");
 expect(container.textContent).toContain("/Users/demo");
 await act(async () => root.render(null));
 expect(h.disconnect).toHaveBeenCalledOnce();
});

it("reports failed mobile connections on the home screen instead of spinning forever", async () => {
 const h = harness();
 await act(async () => root.render(<ChatsScreen api={h.api} now={() => Date.now()} onOpen={vi.fn()} onNew={vi.fn()} onSettings={vi.fn()} onComputers={vi.fn()} />));
 await act(async () => h.emit({ phase: "failed", reason: "ice_failed", message: "TURN is unreachable.", retryable: true }));
 expect(container.textContent).toContain("TURN is unreachable.");
 expect(container.querySelector('[aria-label="Loading chats"]')).toBeNull();
 expect(container.textContent).toContain("Open computers");
});
