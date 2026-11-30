// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import {
  decryptEnvelope,
  encryptEnvelope,
  generateE2eeKeyBase64Url,
  isEncryptedEnvelope,
  type ClientAppFrame,
  type RelayFrame,
  type RemoteBootstrap,
  type ServerAppFrame
} from "@catmobile/protocol";
import { RelayServer } from "../../../relay/src/relay-server.js";
import { DualChannelClient, type WebSocketLike } from "./client.js";

const SAMPLE_BOOTSTRAP: RemoteBootstrap = {
  desktopName: "TestPC",
  platform: "win32",
  version: "2.1.0",
  sessions: [],
  models: [],
  permissions: [],
  questions: [],
  automation: {
    tasks: [],
    runs: [],
    queue: { active: [], queued: [] },
    config: { maxConcurrent: 2, defaultTimeoutMinutes: 30 }
  },
  workspaces: [],
  sshHosts: [],
  sshGroups: [],
  connectedSshHostIds: []
};

describe("DualChannelClient", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it("connects via LAN with E2EE, runs RPC, and receives push events", async () => {
    const e2eeKey = generateE2eeKeyBase64Url();
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    cleanups.push(() => {
      for (const c of wss.clients) c.terminate();
      return new Promise<void>((resolve) => wss.close(() => resolve()));
    });
    const port = (wss.address() as { port: number }).port;

    wss.on("connection", (ws) => {
      ws.on("message", async (raw) => {
        const env = JSON.parse(raw.toString()) as unknown;
        const plain = isEncryptedEnvelope(env) ? await decryptEnvelope(env, e2eeKey) : raw.toString();
        const frame = JSON.parse(plain) as ClientAppFrame;
        const send = async (out: ServerAppFrame) => {
          const sealed = await encryptEnvelope(JSON.stringify(out), e2eeKey);
          ws.send(JSON.stringify(sealed));
        };
        if (frame.type === "auth.hello") {
          await send({ type: "auth.ok", v: 1, desktopName: "TestPC", version: "2.1.0", e2ee: true, bootstrap: SAMPLE_BOOTSTRAP });
        } else if (frame.type === "ping") {
          await send({ type: "pong", ts: frame.ts });
        } else if (frame.type === "rpc.req") {
          await send({ type: "rpc.res", reqId: frame.reqId, ok: true, result: { sessions: [] } });
          await send({ type: "event", event: "toast", data: { level: "info", message: "hello-mobile" } });
        }
      });
    });

    const events: Array<{ event: string; data: unknown }> = [];
    let bootstrapSeen: RemoteBootstrap | undefined;

    const client = new DualChannelClient({
      clientId: "m1",
      clientName: "TestPhone",
      lanTimeoutMs: 500,
      heartbeatIntervalMs: 0,
      WebSocketImpl: WebSocket as unknown as new (url: string) => WebSocketLike,
      onBootstrap: (b) => {
        bootstrapSeen = b;
      },
      onEvent: (event, data) => {
        events.push({ event, data });
      }
    });
    cleanups.push(() => client.dispose());

    await client.connect({
      deviceId: "dev-1",
      desktopName: "TestPC",
      token: "tok-1",
      lanUrl: `ws://127.0.0.1:${port}`,
      e2eeKey
    });

    expect(client.getStatus().phase).toBe("connected");
    expect(client.getStatus().channel).toBe("lan");
    expect(bootstrapSeen?.desktopName).toBe("TestPC");

    const res = await client.rpc("sessions.list", undefined);
    expect(res).toEqual({ sessions: [] });
    await new Promise((r) => setTimeout(r, 40));
    expect(events).toContainEqual({ event: "toast", data: { level: "info", message: "hello-mobile" } });
  });

  it("falls back to Relay when LAN times out or refuses connection", async () => {
    const e2eeKey = generateE2eeKeyBase64Url();
    const relay = new RelayServer({ host: "127.0.0.1", port: 0, heartbeatIntervalMs: 0 });
    const { port: relayPort } = await relay.start();
    cleanups.push(() => relay.close());

    // Simulated desktop connecting outbound to Relay
    const desktopWs = new WebSocket(`ws://127.0.0.1:${relayPort}/ws`);
    await new Promise<void>((resolve) => desktopWs.once("open", () => resolve()));
    cleanups.push(() => desktopWs.close());

    desktopWs.send(JSON.stringify({ type: "relay.register", deviceId: "dev-relay", desktopSecret: "sec-1" } satisfies RelayFrame));
    await new Promise<void>((resolve) => {
      desktopWs.once("message", () => resolve());
    });

    desktopWs.on("message", async (raw) => {
      const frame = JSON.parse(raw.toString()) as RelayFrame;
      if (frame.type !== "relay.forward" || !frame.peerId) return;
      const env = JSON.parse(frame.payload) as unknown;
      const plain = isEncryptedEnvelope(env) ? await decryptEnvelope(env, e2eeKey) : frame.payload;
      const appFrame = JSON.parse(plain) as ClientAppFrame;
      const sendBack = async (out: ServerAppFrame) => {
        const sealed = await encryptEnvelope(JSON.stringify(out), e2eeKey);
        desktopWs.send(JSON.stringify({ type: "relay.forward", peerId: frame.peerId, payload: JSON.stringify(sealed) } satisfies RelayFrame));
      };
      if (appFrame.type === "auth.hello") {
        await sendBack({ type: "auth.ok", v: 1, desktopName: "RelayPC", version: "2.1.0", e2ee: true, bootstrap: SAMPLE_BOOTSTRAP });
      } else if (appFrame.type === "ping") {
        await sendBack({ type: "pong", ts: appFrame.ts });
      } else if (appFrame.type === "rpc.req") {
        await sendBack({ type: "rpc.res", reqId: appFrame.reqId, ok: true, result: { workspaces: [{ path: "D:\\repo", name: "repo" }] } });
      }
    });

    // Pick a closed local port for LAN so LAN fails fast and falls back to Relay
    const deadServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => deadServer.once("listening", () => resolve()));
    const deadPort = (deadServer.address() as { port: number }).port;
    await new Promise<void>((resolve) => deadServer.close(() => resolve()));

    const client = new DualChannelClient({
      clientId: "m2",
      clientName: "TestPhone",
      lanTimeoutMs: 250,
      heartbeatIntervalMs: 0,
      WebSocketImpl: WebSocket as unknown as new (url: string) => WebSocketLike
    });
    cleanups.push(() => client.dispose());

    await client.connect({
      deviceId: "dev-relay",
      desktopName: "RelayPC",
      token: "tok-2",
      lanUrl: `ws://127.0.0.1:${deadPort}`,
      relayUrl: `ws://127.0.0.1:${relayPort}/ws`,
      e2eeKey
    });

    expect(client.getStatus().phase).toBe("connected");
    expect(client.getStatus().channel).toBe("relay");
    const wsRes = await client.rpc("files.workspaces", undefined);
    expect(wsRes.workspaces[0]?.name).toBe("repo");
  });
});
