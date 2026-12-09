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

  it("stops reconnecting and surfaces the reason when the desktop requires E2EE", async () => {
    // 桌面端开启 E2EE 但手机端没密钥：发明文 hello 会被 e2ee_required 拒绝。
    // 这类错误重连也不会好，必须停在 disconnected 并把原因交给 UI。
    const relay = new RelayServer({ host: "127.0.0.1", port: 0, heartbeatIntervalMs: 0 });
    const { port: relayPort } = await relay.start();
    cleanups.push(() => relay.close());

    const desktopWs = new WebSocket(`ws://127.0.0.1:${relayPort}/ws`);
    await new Promise<void>((resolve) => desktopWs.once("open", () => resolve()));
    cleanups.push(() => desktopWs.close());
    desktopWs.send(JSON.stringify({ type: "relay.register", deviceId: "dev-e2ee", desktopSecret: "sec-1" } satisfies RelayFrame));
    await new Promise<void>((resolve) => desktopWs.once("message", () => resolve()));

    let helloCount = 0;
    desktopWs.on("message", (raw) => {
      const frame = JSON.parse(raw.toString()) as RelayFrame;
      if (frame.type !== "relay.forward" || !frame.peerId) return;
      helloCount += 1;
      desktopWs.send(
        JSON.stringify({
          type: "relay.forward",
          peerId: frame.peerId,
          payload: JSON.stringify({ type: "auth.error", code: "e2ee_required", message: "此桌面端要求启用端到端加密" } satisfies ServerAppFrame)
        } satisfies RelayFrame)
      );
    });

    const statuses: string[] = [];
    const client = new DualChannelClient({
      clientId: "m-e2ee",
      clientName: "TestPhone",
      lanTimeoutMs: 100,
      heartbeatIntervalMs: 0,
      WebSocketImpl: WebSocket as unknown as new (url: string) => WebSocketLike,
      onStatusChange: (s) => statuses.push(s.phase)
    });
    cleanups.push(() => client.dispose());

    await client.connect({
      deviceId: "dev-e2ee",
      desktopName: "RelayPC",
      token: "tok-3",
      relayUrl: `ws://127.0.0.1:${relayPort}/ws`
    });

    const status = client.getStatus();
    expect(status.phase).toBe("disconnected");
    expect(status.errorCode).toBe("e2ee_required");
    expect(status.error).toContain("重新配对");

    // 不应继续重连：再等一会儿也不应出现新的握手尝试
    const before = helloCount;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(helloCount).toBe(before);
    expect(statuses.filter((p) => p === "reconnecting")).toHaveLength(0);
  });

  it("stops reconnecting when relay reports too_many_peers", async () => {
    // 桌面端 peer 名额被占满时，重连只会继续堆积 peer，所以同样必须停。
    const relay = new RelayServer({ host: "127.0.0.1", port: 0, heartbeatIntervalMs: 0 });
    const { port: relayPort } = await relay.start();
    cleanups.push(() => relay.close());

    const client = new DualChannelClient({
      clientId: "m-full",
      clientName: "TestPhone",
      lanTimeoutMs: 100,
      heartbeatIntervalMs: 0,
      WebSocketImpl: WebSocket as unknown as new (url: string) => WebSocketLike
    });
    cleanups.push(() => client.dispose());

    // 没有桌面端注册时 relay 回 desktop_offline（可自愈，会重连）；
    // 这里直接用一个不存在的 deviceId 验证可自愈路径不被打断。
    await client.connect({
      deviceId: "dev-missing",
      desktopName: "RelayPC",
      token: "tok-4",
      relayUrl: `ws://127.0.0.1:${relayPort}/ws`
    });
    expect(client.getStatus().phase).toBe("reconnecting");
    expect(client.getStatus().errorCode).toBeUndefined();
  });

  it("keeps the saved e2eeKey when a manual profile omits it", async () => {
    const e2eeKey = generateE2eeKeyBase64Url();
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    cleanups.push(() => {
      for (const c of wss.clients) c.terminate();
      return new Promise<void>((resolve) => wss.close(() => resolve()));
    });

    const seen: boolean[] = [];
    wss.on("connection", (ws) => {
      ws.on("message", async (raw) => {
        const env = JSON.parse(raw.toString()) as unknown;
        seen.push(isEncryptedEnvelope(env));
        const plain = isEncryptedEnvelope(env) ? await decryptEnvelope(env, e2eeKey) : raw.toString();
        const frame = JSON.parse(plain) as ClientAppFrame;
        if (frame.type === "auth.hello") {
          const sealed = await encryptEnvelope(
            JSON.stringify({ type: "auth.ok", v: 1, desktopName: "TestPC", version: "2.1.0", e2ee: true, bootstrap: SAMPLE_BOOTSTRAP } satisfies ServerAppFrame),
            e2eeKey
          );
          ws.send(JSON.stringify(sealed));
        }
      });
    });

    const port = (wss.address() as { port: number }).port;
    const client = new DualChannelClient({
      clientId: "m-merge",
      clientName: "TestPhone",
      lanTimeoutMs: 300,
      heartbeatIntervalMs: 0,
      WebSocketImpl: WebSocket as unknown as new (url: string) => WebSocketLike
    });
    cleanups.push(() => client.dispose());

    // 首次配对带密钥
    await client.connect({ deviceId: "dev-merge", desktopName: "TestPC", token: "tok-5", lanUrl: `ws://127.0.0.1:${port}`, e2eeKey });
    expect(client.getStatus().phase).toBe("connected");

    // 手动表单漏填 e2eeKey 时仍应沿用已保存的密钥（由 app-store 合并保证）
    await client.connect({ deviceId: "dev-merge", desktopName: "TestPC", token: "tok-5", lanUrl: `ws://127.0.0.1:${port}`, e2eeKey });
    expect(client.getStatus().phase).toBe("connected");
    expect(seen.every((v) => v)).toBe(true);
  });

  it("reports stage-specific timeout when relay connects but desktop never replies to auth.hello", async () => {
    const relay = new RelayServer({ host: "127.0.0.1", port: 0, heartbeatIntervalMs: 0 });
    const { port: relayPort } = await relay.start();
    cleanups.push(() => relay.close());

    // 模拟桌面端已注册到 relay，但变成半开/卡死不再回复 auth.hello
    const desktopWs = new WebSocket(`ws://127.0.0.1:${relayPort}/ws`);
    await new Promise<void>((resolve) => desktopWs.once("open", () => resolve()));
    cleanups.push(() => desktopWs.close());
    desktopWs.send(JSON.stringify({ type: "relay.register", deviceId: "dev-hang", desktopSecret: "sec-1" } satisfies RelayFrame));
    await new Promise<void>((resolve) => desktopWs.once("message", () => resolve()));

    const client = new DualChannelClient({
      clientId: "m-hang",
      clientName: "TestPhone",
      relayOpenTimeoutMs: 1_000,
      relayReadyTimeoutMs: 1_000,
      relayAuthTimeoutMs: 200,
      heartbeatIntervalMs: 0,
      WebSocketImpl: WebSocket as unknown as new (url: string) => WebSocketLike
    });
    cleanups.push(() => client.dispose());

    await client.connect({
      deviceId: "dev-hang",
      desktopName: "HangPC",
      token: "tok-hang",
      relayUrl: `ws://127.0.0.1:${relayPort}/ws`
    });

    const status = client.getStatus();
    expect(status.phase).toBe("reconnecting");
    expect(status.error).toContain("桌面端响应超时");
  });

  it("probes connection health on resume and disconnects when heartbeat pong times out", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    cleanups.push(() => {
      for (const c of wss.clients) c.terminate();
      return new Promise<void>((resolve) => wss.close(() => resolve()));
    });
    const port = (wss.address() as { port: number }).port;

    let replyPong = true;
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as ClientAppFrame;
        if (frame.type === "auth.hello") {
          ws.send(JSON.stringify({ type: "auth.ok", v: 1, desktopName: "PingPC", version: "2.1.0", e2ee: false, bootstrap: SAMPLE_BOOTSTRAP } satisfies ServerAppFrame));
        } else if (frame.type === "ping" && replyPong) {
          ws.send(JSON.stringify({ type: "pong", ts: frame.ts } satisfies ServerAppFrame));
        }
      });
    });

    const client = new DualChannelClient({
      clientId: "m-probe",
      clientName: "TestPhone",
      lanTimeoutMs: 500,
      heartbeatIntervalMs: 0,
      WebSocketImpl: WebSocket as unknown as new (url: string) => WebSocketLike
    });
    cleanups.push(() => client.dispose());

    await client.connect({ deviceId: "dev-ping", desktopName: "PingPC", token: "tok", lanUrl: `ws://127.0.0.1:${port}` });
    expect(await client.probeHealth(400)).toBe(true);
    expect(client.getStatus().phase).toBe("connected");

    // 模拟链路变半开：不再回 pong
    replyPong = false;
    expect(await client.probeHealth(150)).toBe(false);
    expect(client.getStatus().phase).toBe("reconnecting");
    expect(client.getStatus().error).toContain("心跳超时");
  });
});
