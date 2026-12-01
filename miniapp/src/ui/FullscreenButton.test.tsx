import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FullscreenButton } from "./FullscreenButton";
import { noTelegramRuntime } from "../telegram/runtime";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("enters and exits Telegram fullscreen and reports a refusal", async () => {
 const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
 const setFullscreen = vi.fn(async (enabled: boolean) => enabled);
 try {
  await act(async () => root.render(<FullscreenButton runtime={{ ...noTelegramRuntime, isMiniApp: true, setFullscreen }} />));
  await act(async () => host.querySelector("button")!.click());
  expect(setFullscreen).toHaveBeenLastCalledWith(true);
  expect(host.textContent).toContain("Выйти из полного экрана");
  await act(async () => host.querySelector("button")!.click());
  expect(setFullscreen).toHaveBeenLastCalledWith(false);
  setFullscreen.mockRejectedValueOnce(new Error("unsupported"));
  await act(async () => host.querySelector("button")!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("недоступен");
  expect(host.querySelector("button")?.textContent).toBe("На весь экран");
 } finally { act(() => root.unmount()); host.remove(); }
});
