import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { createMockApi } from "./api/mock/mockApi";
import type { ScenarioName } from "./api/mock/scenarios";
import type { OpenTerminalInput, StartTaskInput } from "./api/types";
import { NOW_MS } from "./pairing/testing";
import type { AppServices } from "./services";
import { MemoryBackend } from "./storage/fakes";
import { PinnedDeviceStore } from "./storage/pinnedDevices";
import { noTelegramRuntime } from "./telegram/runtime";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./ui/terminal/view", () => ({
  createXtermView: async () => ({
    write: vi.fn(), onData: () => () => undefined,
    fit: () => ({ cols: 80, rows: 24 }), focus: vi.fn(), dispose: vi.fn(),
  }),
}));

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

/** Every `startTask` input the app sent, in order. */
let startInputs: StartTaskInput[] = [];
let terminalInputs: { computerId: string; input: OpenTerminalInput }[] = [];

function services(scenario: ScenarioName): AppServices {
  startInputs = [];
  terminalInputs = [];
  return {
    runtime: noTelegramRuntime,
    openStore: () => PinnedDeviceStore.open({ secure: new MemoryBackend(), device: null }),
    now: () => Date.now(),
    createApi: (store) => {
      const api = createMockApi({
        scenario,
        store,
        runtime: noTelegramRuntime,
        appVersion: "9.9.9",
        describeStorage: () =>
          Promise.resolve({ secureStorage: "available", deviceStorage: "unavailable", active: "secure", note: null }),
      });
      return {
        ...api,
        openTerminal: (computerId, input) => {
          terminalInputs.push({ computerId, input });
          return api.openTerminal(computerId, input);
        },
        startTask: (computerId, input) => {
          startInputs.push(input);
          return api.startTask(computerId, input);
        },
      };
    },
  };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function render(scenario: ScenarioName): Promise<void> {
  await act(async () => {
    root.render(<App services={services(scenario)} />);
  });
  await advance(0);
  // Home is the conversation list now; these flows start from the computers
  // screen, which it links to once the paired computers have loaded. How long
  // that takes depends on the scenario, so poll instead of guessing.
  for (let i = 0; i < 20; i++) {
    const link = [...document.body.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "Computers" || b.textContent === "Pair a computer",
    );
    if (link !== undefined) {
      await act(async () => {
        link.click();
      });
      await advance(10);
      return;
    }
    await advance(50);
  }
  throw new Error(`home never offered a way to the computers screen: ${document.body.textContent}`);
}

function find(text: string): HTMLButtonElement {
  const all = [...document.body.querySelectorAll("button")];
  const found =
    all.find((b) => b.textContent === text || b.getAttribute("aria-label") === text) ??
    all.find((b) => b.textContent?.includes(text) === true);
  if (found === undefined) throw new Error(`no button "${text}" in: ${document.body.textContent}`);
  return found;
}

async function click(text: string, after = 0): Promise<void> {
  await act(async () => {
    find(text).click();
  });
  await advance(after);
}

function heading(): string {
  return document.body.querySelector(".page-title h2")?.textContent ?? "";
}

function dialog(): HTMLElement | null {
  return document.body.querySelector('[role="dialog"]');
}

async function typePrompt(value: string): Promise<void> {
  const area = document.body.querySelector("textarea");
  if (area === null) throw new Error("no textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openChats(scenario: ScenarioName): Promise<void> {
  await render(scenario);
  await click("Work MacBook", 3000);
  expect(document.body.textContent).toContain("secure session");
  await click("Open chats", 3000);
  expect(heading()).toBe("Chats");
}

describe("App flows on mock data", () => {
  it("opens a terminal from a chat and returns to the same conversation", async () => {
    await openChats("happy");
    await click("Add a health check endpoint to the relay", 3000);
    const messages = [...document.body.querySelectorAll(".bubble-user .bubble-text")].map(p => p.textContent);
    expect(messages.length).toBeGreaterThan(0);
    await click("Open terminal", 100);
    expect(document.body.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Terminal");
    expect(terminalInputs).toHaveLength(1);
    expect(terminalInputs[0]?.input.projectId).toBe("proj_agentik");
    expect(terminalInputs[0]?.computerId).toBeTruthy();
    await click("Back", 100);
    expect(heading()).toBe("Add a health check endpoint to the relay");
    expect([...document.body.querySelectorAll(".bubble-user .bubble-text")].map(p => p.textContent)).toEqual(messages);
    expect(find("Open terminal")).toBeDefined();
    await click("Open terminal", 100);
    expect(terminalInputs).toHaveLength(1);
    await click("Back", 100);
  });

  it("renames a chat and keeps the name when reopened without changing messages", async () => {
    await openChats("happy");
    await click("Rename chat: Add a health check endpoint to the relay", 3000);
    const input = dialog()?.querySelector("input");
    if (!input) throw new Error("missing name field");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "My release chat");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save", 100);
    await click("My release chat", 3000);
    expect(heading()).toBe("My release chat");
    expect(document.body.querySelector(".bubble-user .bubble-text")?.textContent).toBe("Add a health check endpoint to the relay");
    await click("Back", 3000);
    expect(document.body.textContent).toContain("My release chat");
  });

  it("lists computers as icon rows with name and OPEN, without technical ids or status text", async () => {
    await render("happy");
    const rows = [...document.body.querySelectorAll("li.computer-row")];
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const row of rows) {
      expect(row.querySelector("img.computer-icon")).not.toBeNull();
      expect(row.querySelector(".computer-name")?.textContent).not.toBe("");
      expect(row.querySelector(".computer-id")).toBeNull();
      expect(row.querySelector(".button-primary")?.textContent).toBe("OPEN");
      expect(row.querySelector(".chip")).toBeNull();
      expect(row.textContent).not.toMatch(/online|offline|pending|replaced|ended|seen|never connected|!/i);
    }
    expect(document.body.textContent).toContain("Demo data");
  });

  it("opens a computer from the row, the name area and the OPEN button", async () => {
    for (const target of ["Open Work MacBook", "Work MacBook"]) {
      await render("happy");
      await click(target, 10);
      expect(heading()).toBe("Work MacBook");
      act(() => root.unmount());
      root = createRoot(container);
    }
    await render("happy");
    await act(async () => {
      document.body.querySelector<HTMLElement>("li.computer-row")?.click();
    });
    await advance(10);
    expect(document.body.querySelector(".page-title h2")).not.toBeNull();
    expect(document.body.querySelector("li.computer-row")).toBeNull();
  });

  it("keeps the connection status on the computer screen, not on the list row", async () => {
    await render("happy");
    await click("Open Work MacBook");
    expect(document.body.textContent).toContain("connecting");
    await advance(3000);
    expect(document.body.textContent).toContain("secure session");
  });

  it("asks before forgetting a computer, from the computer screen", async () => {
    await render("happy");
    expect(document.body.textContent).not.toContain("Forget");
    await click("Open Home Linux box", 10);
    await click("Forget this computer");
    expect(dialog()?.textContent).toContain("Forget Home Linux box?");
    await click("Cancel");
    expect(dialog()).toBeNull();
    await click("Forget this computer");
    await click("Forget computer", 10);
    // Forgetting returns home (the conversation list); the remaining computer
    // is still paired, so reach its row through the new-conversation button.
    await click("Computers", 10);
    expect(document.body.querySelector("li.computer-row")).not.toBeNull();
    expect(document.body.textContent).not.toContain("Home Linux box");
  });

  it("shows connection settings and agents without a project list", async () => {
    await render("happy");
    await click("Work MacBook");
    expect(document.body.textContent).toContain("connecting");
    expect(document.body.textContent).not.toContain("proj_agentik");
    await advance(3000);
    expect(document.body.textContent).not.toContain("proj_agentik");
    expect(document.body.textContent).not.toContain("Saved folders");
    expect(document.body.textContent).not.toContain("Projects");
    expect(find("Open chats")).toBeDefined();
    expect(document.body.textContent).toContain("Claude Code");
    expect(document.body.textContent).toContain("Cursor Agent");
    expect(document.body.textContent).not.toContain("Billing service");
  });

  it("runs a new task, streams events and shows the result", async () => {
    await openChats("happy");
    await click("New chat", 3000);
    expect((document.body.querySelector(".composer-send") ?? find("Send")) as HTMLButtonElement).toHaveProperty("disabled", true);
    await typePrompt("Make the relay tests pass");
    await click("Send", 0);
    expect(heading()).toBe("Chat");
    await advance(3000);
    expect(document.body.textContent).toContain("Continues on your computer.");
    expect(document.body.querySelector(".bubble-agent .chip-label")?.textContent).toBe("Responding…");
    expect(find("Stop response").disabled).toBe(false);
    expect((document.body.querySelector(".composer-send") ?? find("Send")) as HTMLButtonElement).toHaveProperty("disabled", true);
    await advance(20_000);
    // The chip is only for a turn that runs or ended otherwise; a reply that succeeded has none.
    expect(document.body.querySelector(".bubble-agent .chip")).toBeNull();
    expect(document.body.textContent).toContain("Added a /healthz route");
    expect(document.body.textContent).toContain("relay/src/index.ts");
    expect(document.body.textContent).not.toContain("Continues on your computer.");
    expect(find("Copy")).toBeDefined();
  });

  it("shows a seeded conversation turn by turn and sends a follow-up into the same session", async () => {
    await openChats("happy");
    // One row per conversation, titled by its first message.
    expect(document.body.textContent).toContain("Add a health check endpoint to the relay");
    expect(document.body.textContent).not.toContain("Now add a regression test for it");

    await click("Add a health check endpoint to the relay", 3000);
    expect(heading()).toBe("Add a health check endpoint to the relay");
    const prompts = [...document.body.querySelectorAll(".bubble-user .bubble-text")].map((p) => p.textContent);
    expect(prompts).toEqual([
      "Add a health check endpoint to the relay",
      "Now add a regression test for it",
      "Did you touch anything else?",
    ]);
    expect(document.body.querySelectorAll(".bubble-agent")).toHaveLength(3);
    expect(document.body.textContent).toContain("Added a regression test for /healthz");
    expect(document.body.textContent).toContain("relay/src/index.test.ts");
    expect((document.body.querySelector(".composer-send") ?? find("Send")) as HTMLButtonElement).toHaveProperty("disabled", true);

    await typePrompt("Thanks. Anything left to do?");
    expect(find("Send").disabled).toBe(false);
    await click("Send", 0);
    expect(startInputs).toHaveLength(1);
    expect(startInputs[0]?.sessionId).toBeDefined();
    expect(startInputs[0]?.prompt).toBe("Thanks. Anything left to do?");
    // The composer is cleared, the message is in the conversation, and Send waits for the reply.
    expect(document.body.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("");
    expect(document.body.querySelectorAll(".bubble-user")).toHaveLength(4);
    expect((document.body.querySelector(".composer-send") ?? find("Send")) as HTMLButtonElement).toHaveProperty("disabled", true);
    await advance(10_000);
    expect(document.body.querySelectorAll(".bubble-agent")).toHaveLength(4);
    expect(document.body.textContent).toContain("I only touched relay/src/index.ts");
    await typePrompt("Great");
    expect(find("Send").disabled).toBe(false);
    await click("Send", 10_000);
    expect(startInputs).toHaveLength(2);
    expect(startInputs[1]?.sessionId).toBe(startInputs[0]?.sessionId);
    expect(startInputs[1]?.requestId).not.toBe(startInputs[0]?.requestId);
    expect(document.body.querySelectorAll(".bubble-user")).toHaveLength(5);
  });

  it("stops a task only after confirmation and shows cancelled when confirmed", async () => {
    await openChats("happy");
    await click("New chat", 3000);
    await typePrompt("Long job");
    await click("Send", 2500);
    await click("Stop response");
    expect(dialog()?.textContent).toContain("Stop this task?");
    await click("Keep running");
    expect(dialog()).toBeNull();
    await click("Stop response");
    const confirm = [...(dialog()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Stop response");
    await act(async () => confirm?.click());
    await advance(0);
    expect(document.body.textContent).toContain("Stopping… waiting for the computer");
    expect(document.body.querySelector(".bubble-agent .chip-label")?.textContent).toBe("stop requested");
    await advance(2000);
    expect(document.body.querySelector(".bubble-agent .chip-label")?.textContent).toBe("cancelled");
    // A stopped turn leaves the conversation open for the next message.
    await typePrompt("Never mind");
    expect(find("Send").disabled).toBe(false);
  });

  it("opens the approval sheet with the exact operation and applies the decision to that request only", async () => {
    await openChats("approval");
    await click("Fix the failing protocol tests", 3000);
    const sheet = dialog();
    expect(sheet?.textContent).toContain("npm ci --no-audit --no-fund");
    expect(sheet?.textContent).toContain("working directory: project root");
    expect(sheet?.textContent).toContain("This decision applies only to this request");
    const firstId = sheet?.querySelector("dd .mono")?.textContent;
    await click("Approve", 10);
    expect(dialog()).toBeNull();
    expect(document.body.textContent).toContain("You approved this request.");
    await advance(5000);
    const next = dialog();
    expect(next?.textContent).toContain("protocol/vectors/noise-xx.json");
    expect(next?.querySelector("dd .mono")?.textContent).not.toBe(firstId);
    await click("Deny", 10);
    expect(document.body.textContent).toContain("You denied this request.");
    await advance(5000);
    expect(document.body.querySelector(".bubble-agent .chip")).toBeNull();
    expect(document.body.textContent).toContain("Activity (");
  });

  it("shows recovery_required with its explanation and no automatic retry", async () => {
    await openChats("recovery");
    await click("New chat", 3000);
    await typePrompt("Regenerate vectors");
    await click("Send", 10_000);
    expect(document.body.querySelector(".bubble-agent .chip-label")?.textContent).toBe("recovery required");
    expect(document.body.textContent).toContain("The outcome is unknown");
    expect(document.body.textContent).toContain("never restarts such a task automatically");
    // Nothing was started again; the message only returns to the composer, for the user to send.
    expect(startInputs).toHaveLength(1);
    await click("Put this message back in the composer", 10);
    expect(document.body.querySelector("textarea")?.value).toBe("Regenerate vectors");
    expect(startInputs).toHaveLength(1);
  });

  it("shows a failed connection with Retry for an offline computer", async () => {
    await render("offline");
    await click("Work MacBook", 3000);
    expect(document.body.textContent).toContain("connection failed");
    expect(document.body.textContent).toContain("is not connected");
    await click("Retry", 10);
    expect(document.body.textContent).toContain("connecting");
  });

  it("moves to the access ended screen when the computer revokes the phone", async () => {
    await render("revoked");
    await click("Work MacBook", 3000);
    await advance(8000);
    expect(heading()).toBe("Access ended");
    expect(document.body.textContent).toContain("Work MacBook ended access for this phone");
    expect(document.body.textContent).toContain("not restored automatically");
    await click("Back to computers", 10);
    // That returns home (the conversation list); the computers screen is one
    // step further.
    await click("Computers", 10);
    // The list row shows no status; opening a revoked computer leads to the access-ended screen.
    expect(document.body.textContent).not.toContain("access ended");
    await click("Open Work MacBook", 10);
    expect(heading()).toBe("Access ended");
  });

  it("does not allow starting a task when Codex is missing", async () => {
    await openChats("codex_missing");
    await click("New chat", 3000);
    await typePrompt("Anything");
    expect(document.body.textContent).toContain("Not installed on Work MacBook");
    expect((document.body.querySelector(".composer-send") ?? find("Send")) as HTMLButtonElement).toHaveProperty("disabled", true);
  });

  it("opens Settings from a computer screen and returns home after clearing local data", async () => {
    await render("offline");
    await click("Work MacBook", 3000);
    expect(document.body.textContent).toContain("connection failed");
    await click("Settings and diagnostics", 10);
    expect(heading()).toBe("Settings");
    await click("Clear local pinned data");
    await click("Clear data", 10);
    expect(document.body.textContent).toContain("Local pinned data cleared.");
    await click("Back", 10);
    expect(heading()).toBe("Chats");
    expect(document.body.textContent).toContain("No computer paired yet.");
  });

  it("shows diagnostics and clears local data after confirmation", async () => {
    await render("happy");
    await click("Settings and diagnostics", 10);
    expect(heading()).toBe("Settings");
    const text = document.body.textContent ?? "";
    expect(text).toContain("9.9.9");
    expect(text).toContain("wss://relay.agentik.example");
    expect(text).toContain("SecureStorage");
    await click("Clear local pinned data");
    await click("Clear data", 10);
    expect(document.body.textContent).toContain("Local pinned data cleared.");
    await click("Back", 10);
    await click("Pair a computer", 10);
    expect(document.body.textContent).toContain("No computers paired yet.");
  });
});
