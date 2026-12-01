import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { createLiveApi } from "./api/live/liveApi";
import { attachingRelay, FakeSocket, noiseDaemon, sessionEvent, type NoiseDaemon } from "./api/live/testing";
import type { OpenLink } from "./api/live/connection";
import { decodeBase32, encodeBase64Url } from "./encoding";
import { asText, NOW_MS, validWire } from "./pairing/testing";
import type { TaskView } from "./protocol/messages";
import { RelayClient } from "./relay/client";
import { generateNoiseKeyPair, noiseChannelFactory } from "./secure/noise";
import type { SecureChannelFactory } from "./secure/seam";
import { storageFromPersistence, type AppServices } from "./services";
import { MemoryBackend } from "./storage/fakes";
import { PhoneIdentityStore } from "./storage/phoneIdentity";
import { PinnedDeviceStore, type PinnedDevice } from "./storage/pinnedDevices";
import { noTelegramRuntime } from "./telegram/runtime";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;
let storageSpy: ReturnType<typeof vi.spyOn>;
const daemons: NoiseDaemon[] = [];

beforeEach(() => {
  storageSpy = vi.spyOn(Storage.prototype, "setItem");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  storageSpy.mockRestore();
  for (const d of daemons.splice(0)) d.dispose();
});

/** A relay whose socket never opens: the computer screen stays on its first step. */
function silentRelay(device: PinnedDevice): RelayClient {
  const deviceId = decodeBase32(device.deviceId);
  if (deviceId === null) throw new Error("invalid device id");
  return new RelayClient({
    relayUrl: device.relayUrl,
    deviceId,
    deviceIdText: device.deviceId,
    createSocket: () => new FakeSocket(() => undefined),
  });
}

/** The live backend wired to test doubles for the relay and the secure channel. */
function services(
  backend: MemoryBackend | null,
  wiring: {
    readonly createRelayClient: (device: PinnedDevice) => RelayClient;
    readonly openLink?: OpenLink;
    readonly secureChannel: SecureChannelFactory;
  } = { createRelayClient: silentRelay, secureChannel: noiseChannelFactory },
): AppServices {
  return {
    runtime: noTelegramRuntime,
    openStore: () => PinnedDeviceStore.open({ secure: backend, device: null }),
    now: () => NOW_MS,
    createApi: (store) =>
      createLiveApi({
        store,
        runtime: noTelegramRuntime,
        openIdentityStore: () => PhoneIdentityStore.open({ secure: backend, device: null }),
        createRelayClient: wiring.createRelayClient,
        openLink: wiring.openLink ?? attachingRelay().openLink,
        webRtcSupport: () => ({ supported: true }),
        secureChannel: wiring.secureChannel,
        describeStorage: () => Promise.resolve(storageFromPersistence(store)),
        appVersion: "0.0.0-test",
        now: () => NOW_MS,
      }),
  };
}

async function render(s: AppServices): Promise<void> {
  await act(async () => {
    root.render(<App services={s} />);
  });
  await goToComputers();
}

function button(label: string): HTMLButtonElement {
  const all = [...document.body.querySelectorAll("button")];
  const found = all.find((b) => b.textContent === label || b.getAttribute("aria-label") === label) ?? all.find((b) => b.textContent?.includes(label) === true);
  if (found === undefined) throw new Error(`no button "${label}" in: ${document.body.textContent}`);
  return found;
}

/**
 * Home is the conversation list; these tests work on the computers screen.
 * The link it offers depends on whether any computer is paired yet, and home
 * re-renders while it loads, so find and click in the same step.
 */
async function goToComputers(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const link = [...document.body.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "Computers" || b.textContent === "Pair a computer",
    );
    if (link !== undefined) {
      await act(async () => {
        link.click();
      });
      return;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`home never offered a way to the computers screen: ${document.body.textContent}`);
}

async function click(label: string): Promise<void> {
  await act(async () => {
    button(label).click();
  });
}

/** Lets real async work (WebCrypto digests, storage, Noise) finish inside act. */
async function settle(until: () => boolean): Promise<void> {
  for (let i = 0; i < 150 && !until(); i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function type(value: string): Promise<void> {
  const area = document.body.querySelector("textarea");
  if (area === null) throw new Error("no textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const has = (text: string): boolean => document.body.textContent?.includes(text) === true;

describe("App", () => {
  it("shows the explicit unsupported state and cannot start pairing", async () => {
    await render(services(null));
    expect(document.body.textContent).toContain("Persistent access is not supported on this device");
    expect(button("Connect a computer").disabled).toBe(true);
  });

  it("opens confirmation immediately after pinning, and lists the computer without status text", async () => {
    await render(services(new MemoryBackend()));
    expect(document.body.textContent).toContain("No computers paired yet");
    // The live backend is not labelled as demo data.
    expect(document.body.textContent).not.toContain("Demo data");

    await click("Connect a computer");
    await type(asText(validWire()));
    await click("Check invitation");
    await settle(() => has("not trusted yet"));
    expect(document.body.textContent).toContain("not trusted yet");

    await click("Pin this computer");
    // Pairing opens the connection immediately rather than leaving an unused
    // invitation behind on the chat list.
    expect(document.body.textContent).toContain("Confirm on computer");
    await click("Back");
    await goToComputers();
    await settle(() => document.body.querySelector("li.computer-row") !== null);
    // The list row shows the computer, but no status text.
    expect(document.body.querySelector("li.computer-row .button-primary")?.textContent).toBe("OPEN");
    expect(document.body.textContent).not.toContain("pending confirmation");

    await click("OPEN");
    // The computer's own screen carries the confirmation step.
    await settle(() => has("Confirm on computer"));
    expect(document.body.textContent).toContain("Confirm on computer");
  });

  it("rejects an expired invitation with a readable message", async () => {
    await render(services(new MemoryBackend()));
    await click("Connect a computer");
    await type(asText(validWire({ expires_at: NOW_MS / 1000 - 10 })));
    await click("Check invitation");
    await settle(() => document.body.querySelector('[role="alert"]') !== null);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("expired");
    expect(document.body.textContent).not.toContain("Pin this computer");
  });

  it("checks a scanned invitation and rejects a tampered scan", async () => {
    const wire = validWire();
    const text = asText(wire);
    // One character changed inside the signature, as a misread QR code would.
    const tampered = text.slice(0, 250) + (text[250] === "A" ? "B" : "A") + text.slice(251);
    const scans = [tampered, text];
    const prompts: string[] = [];
    const scanning: AppServices = {
      ...services(new MemoryBackend()),
      runtime: {
        ...noTelegramRuntime,
        supportsMethod: (method) => method === "web_app_open_scan_qr_popup",
        scanQr: (prompt) => {
          prompts.push(prompt);
          return Promise.resolve(scans.shift() ?? null);
        },
      },
    };
    await render(scanning);
    await click("Connect a computer");

    await click("Scan QR code");
    await settle(() => document.body.querySelector('[role="alert"]') !== null);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("signature");
    expect(document.body.textContent).not.toContain("Pin this computer");

    await click("Scan QR code");
    await settle(() => has("not trusted yet"));
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector("dl")?.textContent).toContain(String(wire["device_id"]));
    expect(prompts).toHaveLength(2);
  });

  it("does not render the invitation secret", async () => {
    await render(services(new MemoryBackend()));
    await click("Connect a computer");
    const wire = validWire();
    await type(asText(wire));
    await click("Check invitation");
    await settle(() => document.body.querySelector("dl") !== null);
    const summary = document.body.querySelector("dl")?.textContent ?? "";
    expect(summary).toContain(String(wire["device_id"]));
    expect(summary).not.toContain(String(wire["invitation_secret"]));
    expect(summary).not.toContain(String(wire["invitation_id"]));
  });

  it("submits pairing over Noise XX, waits for local approval, opens chats directly, starts and stops a response", async () => {
    const daemonKeys = await generateNoiseKeyPair();
    const wire = validWire({ noise_public_key: encodeBase64Url(daemonKeys.publicKey) });
    const deviceId = String(wire["device_id"]);
    let paired = false;
    let current: TaskView | null = null;
    const taskView = (state: TaskView["state"], prompt: string): TaskView => ({
      task_id: "t-1",
      session_id: "s-1",
      project_id: "repo",
      agent: "codex",
      prompt,
      state,
      result_text: "",
      error_message: "",
      pending_approval: null,
      created_at: NOW_MS / 1000,
      updated_at: NOW_MS / 1000,
    });

    const daemon = await noiseDaemon(deviceId, daemonKeys, (frame) => {
      switch (frame.method) {
        case "device.info":
          return {
            result: { device_id: deviceId, paired, pairing_state: paired ? "paired" : "unpaired", capabilities: ["codex"] },
          };
        case "pair.submit":
          expect(frame.params["invitation_secret"]).toBe(wire["invitation_secret"]);
          return { result: { state: "awaiting_local_approval", device_id: deviceId, verification_code: "ab:cd:ef:01" } };
        case "fs.list":
          return { result: { path: "/Users/demo", parent: "/Users", directories: [] } };
        case "project.list":
          return { result: { projects: [{ project_id: "repo", name: "agentik", agents: ["codex"] }] } };
        case "agent.list":
          return { result: { agents: [{ name: "codex", available: true, authenticated: true, version: "0.160.0" }] } };
        case "session.list":
          return { result: { sessions: [], truncated: false } };
        case "task.start":
          current = taskView("running", String(frame.params["prompt"]));
          return { result: { task: current } };
        case "session.open":
          return {
            result: {
              session_id: "s-1",
              project_id: "repo",
              agent: "codex",
              last_seq: 1,
              tasks: current === null ? [] : [current],
            },
          };
        case "task.get":
          return current === null ? { error: { code: "not_found", message: "task not found" } } : { result: { task: current } };
        case "events.resume":
          return { result: { session_id: "s-1", events: [], next_seq: 1 } };
        case "task.cancel":
          current = taskView("cancel_requested", current?.prompt ?? "");
          return { result: { task: current } };
        default:
          return undefined;
      }
    });
    daemons.push(daemon);

    const backend = new MemoryBackend("secure");
    await render(services(backend, { ...daemon.relay.wiring, secureChannel: noiseChannelFactory }));
    await click("Connect a computer");
    await type(asText(wire));
    await click("Check invitation");
    await settle(() => has("Pin this computer"));
    await click("Pin this computer");
    // No extra navigation: submit the pasted invitation and await approval.
    await settle(() => has("ab:cd:ef:01"));
    expect(document.body.textContent).toContain("waiting for confirmation");

    // The operator confirms the phone on the computer.
    paired = true;
    daemon.push({ v: 1, type: "event", event: "pair.updated", data: { device_id: deviceId, state: "paired" } });
    await settle(() => has("Open chats"));
    expect(document.body.textContent).toContain("secure session");
    expect(document.body.textContent).toContain("Codex 0.160.0");

    await click("Open chats");
    await settle(() => has("New chat"));
    expect(document.body.textContent).not.toContain("Projects");
    await click("New chat");
    await settle(() => has("Version 0.160.0"));
    await type("Fix bug");
    await click("Send");
    await settle(() => has("Closing the app does not cancel the task"));
    await settle(() => document.body.querySelector(".chip-label")?.textContent === "Thinking…");
    expect(document.body.querySelector(".chip-label")?.textContent).toBe("Thinking…");

    daemon.push(
      sessionEvent({
        session_id: "s-1",
        task_id: "t-1",
        seq: 2,
        kind: "item",
        payload: { item_type: "agentMessage", text: "Looking at the failing test" },
        created_at: NOW_MS / 1000,
      }),
    );
    await settle(() => has("Looking at the failing test"));
    expect(document.body.textContent).toContain("Looking at the failing test");

    await click("Stop response");
    const confirm = [...(document.body.querySelector('[role="dialog"]')?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === "Stop response",
    );
    await act(async () => confirm?.click());
    await settle(() => document.body.querySelector(".chip-label")?.textContent === "stop requested");
    expect(document.body.querySelector(".chip-label")?.textContent).toBe("stop requested");
    expect(daemon.requests.some((r) => r.method === "task.cancel")).toBe(true);

    // The pin is confirmed, and the one-time secret was never persisted anywhere.
    const storedPin = await backend.get("agentik_pin_" + deviceId);
    expect(storedPin).toContain('"state":"confirmed"');
    expect(storedPin).not.toContain(String(wire["invitation_secret"]));
    for (const value of backend.data.values()) expect(value).not.toContain(String(wire["invitation_secret"]));
    expect(storageSpy).not.toHaveBeenCalled();
  });
});
