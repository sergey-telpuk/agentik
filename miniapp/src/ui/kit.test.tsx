import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Sheet } from "./kit";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("escapes the sticky header and follows the visible viewport above the keyboard", () => {
  const host = document.createElement("header");
  document.body.append(host);
  const root = createRoot(host);
  const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  const close = vi.fn();
  try {
    act(() => root.render(<Sheet title="Rename chat" onClose={close} footer={<button>Save</button>}><input aria-label="Chat name" /></Sheet>));
    const backdrop = document.querySelector<HTMLElement>(".sheet-backdrop")!;
    expect(backdrop.parentElement).toBe(document.body);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(backdrop.style.height).toBe("800px");
    viewport.height = 360;
    viewport.offsetTop = 40;
    act(() => viewport.dispatchEvent(new Event("resize")));
    expect(backdrop.style.height).toBe("360px");
    expect(backdrop.style.top).toBe("40px");
    viewport.offsetTop = 60;
    act(() => viewport.dispatchEvent(new Event("scroll")));
    expect(backdrop.style.top).toBe("60px");
    expect(document.activeElement?.textContent).toBe("Rename chat");
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(close).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.classList.contains("sheet-open")).toBe(false);
    host.remove();
    vi.unstubAllGlobals();
  }
});
