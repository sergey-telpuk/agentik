import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AgentikApi, Computer } from "../api/types";
import { ComputerScreen } from "./ComputerScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("offers a new invitation for an unpaired client without forgetting its computer", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onPair = vi.fn();
  const onForget = vi.fn();
  try {
    act(() => root.render(<ComputerScreen
      api={{} as AgentikApi} computer={{ id: "pc", name: "Agentik" } as Computer}
      connection={{ phase: "failed", reason: "not_paired", message: "Pairing required", retryable: false }}
      onPair={onPair} onForget={onForget} onRetry={vi.fn()} onChats={vi.fn()} onSettings={vi.fn()} onBack={vi.fn()}
    />));
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === "Pair with invitation");
    expect(button).toBeDefined();
    act(() => button!.click());
    expect(onPair).toHaveBeenCalledOnce();
    expect(onForget).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
