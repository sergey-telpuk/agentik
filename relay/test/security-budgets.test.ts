import { afterEach, describe, expect, it } from "vitest";
import { env, runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { LIMITS } from "../src/limits";
import { connectAttachedClient, connectRegisteredDevice, createDevice, expectMessage } from "./helpers";

const bindings = env as unknown as { DEVICE: DurableObjectNamespace; TURN_BUDGET: DurableObjectNamespace; TURN_SERVERS?: string };
const budget = () => bindings.TURN_BUDGET.get(bindings.TURN_BUDGET.idFromName("global"));

afterEach(async () => {
  await runInDurableObject(budget(), (_instance, state) => state.storage.deleteAll());
  delete bindings.TURN_SERVERS;
});

describe("shared TURN budget", () => {
  it("atomically limits issuance across independently registered device keys", async () => {
    bindings.TURN_SERVERS = JSON.stringify([{ urls: "turns:turn.example:5349", username: "u", credential: "c" }]);
    const peers = await Promise.all([0, 1, 2].map(async () => connectRegisteredDevice(await createDevice())));
    await runInDurableObject(budget(), (_instance, state) => state.storage.put("turn:global", { windowStart: Date.now(), count: LIMITS.maxTurnIssuesPerDay - 1 }));
    peers.forEach(peer => peer.sendJson({ type: "turn" }));
    const replies = await Promise.all(peers.map(peer => peer.next()));
    expect(replies.filter(reply => reply.type === "turn")).toHaveLength(1);
    expect(replies.filter(reply => reply.type === "error")).toHaveLength(2);
    peers.forEach(peer => peer.close());
  });

  it("renews the global issuance budget after its window expires", async () => {
    await runInDurableObject(budget(), (_instance, state) => state.storage.put("turn:global", { windowStart: Date.now() - LIMITS.turnWindowMs - 1, count: LIMITS.maxTurnIssuesPerDay }));
    expect((await budget().fetch("https://quota.internal/issue", { method: "POST" })).status).toBe(204);
  });
});

describe("bounded signaling sessions", () => {
  it("expires an attached client even while it has recent activity", async () => {
    const device = await createDevice();
    const daemon = await connectRegisteredDevice(device);
    const phone = await connectAttachedClient(device.deviceIdText, device.deviceId);
    await expectMessage(daemon, "peer_state");
    const room = bindings.DEVICE.get(bindings.DEVICE.idFromName(device.deviceIdText));
    await runInDurableObject(room, (_instance, state) => {
      for (const ws of state.getWebSockets()) {
        const attachment = ws.deserializeAttachment();
        if (attachment.role === "client") ws.serializeAttachment({ ...attachment, attachedAt: Date.now() - LIMITS.clientLifetimeMs - 1, lastActivity: Date.now() });
      }
    });
    await runDurableObjectAlarm(room);
    expect((await expectMessage(phone, "error")).code).toBe("expired");
    expect((await expectMessage(daemon, "peer_state")).present).toBe(false);
    expect(daemon.closed).toBeNull();
    daemon.close(); phone.close();
  });

  it.each(["client", "device"])("enforces lifetime byte budgets on the %s direction", async direction => {
    const device = await createDevice();
    const daemon = await connectRegisteredDevice(device);
    const phone = await connectAttachedClient(device.deviceIdText, device.deviceId);
    await expectMessage(daemon, "peer_state");
    const room = bindings.DEVICE.get(bindings.DEVICE.idFromName(device.deviceIdText));
    await runInDurableObject(room, (_instance, state) => {
      for (const ws of state.getWebSockets()) {
        const attachment = ws.deserializeAttachment();
        if (attachment.role === "client") ws.serializeAttachment({ ...attachment, signalBytes: LIMITS.maxSignalBytesPerClient });
      }
    });
    if (direction === "client") phone.sendSignal(new Uint8Array([1]), undefined, "ice");
    else daemon.sendSignal(new Uint8Array([1]), phone.connectionId, "ice");
    expect((await expectMessage(phone, "error")).code).toBe("rate_limited");
    expect((await expectMessage(daemon, "peer_state")).present).toBe(false);
    daemon.close(); phone.close();
  });
});
