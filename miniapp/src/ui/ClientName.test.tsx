import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AgentikApi } from "../api/types";
import { ClientName } from "./ClientName";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shows the desktop name, saves edits, and refreshes subsequent desktop changes", async () => {
  vi.useFakeTimers();
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let saved = "oooooo";
  const rename = vi.fn(async (_id: string, name: string) => { saved = name; return { ok: true, value: name }; });
  const api = { getClientName: async () => ({ ok: true, value: saved }), renameClient: rename } as unknown as AgentikApi;
  try {
    await act(async () => root.render(<ClientName api={api} computerId="pc" />));
    expect(host.textContent).toContain("oooooo");
    await act(async () => host.querySelector("button")!.click());
    const input = document.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "My laptop");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => [...document.querySelectorAll("button")].find(b => b.textContent === "Save")!.click());
    expect(rename).toHaveBeenCalledWith("pc", "My laptop");
    expect(host.textContent).toContain("My laptop");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    saved = "Desktop changed name";
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(host.textContent).toContain(saved);
  } finally {
    act(() => root.unmount()); host.remove(); vi.useRealTimers();
  }
});
