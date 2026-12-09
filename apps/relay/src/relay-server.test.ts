import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { RelayFrame } from "@catmobile/protocol";
import { RelayServer } from "./relay-server.js";

function nextFrame(ws: WebSocket): Promise<RelayFrame> {
  return new Promise((resolve, reject) => {
    const onMsg = (raw: WebSocket.RawData) => {
      cleanup();
      resolve(JSON.parse(raw.toString()) as RelayFrame);
    };
    const onErr = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      ws.off("message", onMsg);
      ws.off("error", onErr);
    };
    ws.on("message", onMsg);
    ws.on("error", onErr);
  });
}

function connectWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

describe("RelayServer", () => {
  const servers: RelayServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  it("handles /healthz, desktop registration, mobile connect, and bidirectional forwarding", async () => {
    const server = new RelayServer({ host: "127.0.0.1", port: 0, heartbeatIntervalMs: 0 });
    servers.push(server);
    const { port } = await server.start();

    const health = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.json() as Promise<{ ok: boolean; desktops: number }>);
    expect(health.ok).toBe(true);
    expect(health.desktops).toBe(0);

    const desktopWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const regP = nextFrame(desktopWs);
    desktopWs.send(JSON.stringify({ type: "relay.register", deviceId: "dev-1", desktopSecret: "sec-1" }));
    expect(await regP).toEqual({ type: "relay.registered", deviceId: "dev-1" });

    const mobileWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const joinedP = nextFrame(desktopWs);
    const readyP = nextFrame(mobileWs);
    mobileWs.send(JSON.stringify({ type: "relay.connect", deviceId: "dev-1", clientId: "phone-1" }));

    const ready = await readyP;
    const joined = await joinedP;
    expect(ready.type).toBe("relay.ready");
    expect(joined.type).toBe("relay.peer-joined");
    if (ready.type !== "relay.ready" || joined.type !== "relay.peer-joined") throw new Error("unexpected");
    expect(ready.peerId).toBe(joined.peerId);

    // Mobile -> Desktop
    const toDesktopP = nextFrame(desktopWs);
    mobileWs.send(JSON.stringify({ type: "relay.forward", payload: '{"ping":1}' }));
    expect(await toDesktopP).toEqual({ type: "relay.forward", peerId: ready.peerId, payload: '{"ping":1}' });

    // Desktop -> Mobile
    const toMobileP = nextFrame(mobileWs);
    desktopWs.send(JSON.stringify({ type: "relay.forward", peerId: ready.peerId, payload: '{"pong":1}' }));
    expect(await toMobileP).toEqual({ type: "relay.forward", payload: '{"pong":1}' });

    // Peer disconnect notifies desktop
    const leftP = nextFrame(desktopWs);
    mobileWs.close();
    expect(await leftP).toEqual({ type: "relay.peer-left", peerId: ready.peerId });
    desktopWs.close();
  });

  it("rejects unauthorized desktop when accessKey is set and reports offline desktops", async () => {    const server = new RelayServer({ host: "127.0.0.1", port: 0, accessKey: "top-secret", heartbeatIntervalMs: 0 });
    servers.push(server);
    const { port } = await server.start();

    const mobileWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const errP = nextFrame(mobileWs);
    mobileWs.send(JSON.stringify({ type: "relay.connect", deviceId: "missing", clientId: "c1" }));
    const errFrame = await errP;
    expect(errFrame).toMatchObject({ type: "relay.error", code: "desktop_offline" });
    mobileWs.close();

    const badDesktop = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const authErrP = nextFrame(badDesktop);
    badDesktop.send(JSON.stringify({ type: "relay.register", deviceId: "dev-1", desktopSecret: "sec-1", accessKey: "wrong" }));
    expect(await authErrP).toMatchObject({ type: "relay.error", code: "unauthorized" });
  });

  it("lets the desktop kick a peer, freeing the peer slot and closing the mobile socket", async () => {
    const server = new RelayServer({ host: "127.0.0.1", port: 0, heartbeatIntervalMs: 0, maxPeersPerDesktop: 1 });
    servers.push(server);
    const { port } = await server.start();

    const desktopWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const regP = nextFrame(desktopWs);
    desktopWs.send(JSON.stringify({ type: "relay.register", deviceId: "dev-1", desktopSecret: "sec-1" }));
    expect(await regP).toEqual({ type: "relay.registered", deviceId: "dev-1" });

    const mobileWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const joinedP = nextFrame(desktopWs);
    const readyP = nextFrame(mobileWs);
    mobileWs.send(JSON.stringify({ type: "relay.connect", deviceId: "dev-1", clientId: "phone-1" }));
    const ready = await readyP;
    const joined = await joinedP;
    if (ready.type !== "relay.ready" || joined.type !== "relay.peer-joined") throw new Error("unexpected");
    expect(server.stats().clients).toBe(1);

    // 名额已满：第二个手机端应被 too_many_peers 拒绝
    const second = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const tooManyP = nextFrame(second);
    second.send(JSON.stringify({ type: "relay.connect", deviceId: "dev-1", clientId: "phone-2" }));
    expect(await tooManyP).toMatchObject({ type: "relay.error", code: "too_many_peers" });
    second.close();

    // 桌面端踢掉第一个 peer：手机端收到 kicked 并被关闭
    const kickedP = nextFrame(mobileWs);
    desktopWs.send(JSON.stringify({ type: "relay.kick", peerId: ready.peerId } satisfies RelayFrame));
    expect(await kickedP).toMatchObject({ type: "relay.error", code: "kicked" });
    expect(server.stats().clients).toBe(0);

    // 名额已释放：新连接可以进来
    const third = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const thirdReadyP = nextFrame(third);
    third.send(JSON.stringify({ type: "relay.connect", deviceId: "dev-1", clientId: "phone-3" }));
    expect(await thirdReadyP).toMatchObject({ type: "relay.ready" });
    third.close();
    desktopWs.close();
  });

  it("ignores relay.kick from a mobile peer so phones cannot disconnect each other", async () => {
    const server = new RelayServer({ host: "127.0.0.1", port: 0, heartbeatIntervalMs: 0 });
    servers.push(server);
    const { port } = await server.start();

    const desktopWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const regP = nextFrame(desktopWs);
    desktopWs.send(JSON.stringify({ type: "relay.register", deviceId: "dev-1", desktopSecret: "sec-1" }));
    await regP;

    const mobileWs = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const readyP = nextFrame(mobileWs);
    mobileWs.send(JSON.stringify({ type: "relay.connect", deviceId: "dev-1", clientId: "phone-1" }));
    const ready = await readyP;
    if (ready.type !== "relay.ready") throw new Error("unexpected");

    // 手机端冒充桌面端发 kick：必须被忽略，peer 仍然存活
    mobileWs.send(JSON.stringify({ type: "relay.kick", peerId: ready.peerId } satisfies RelayFrame));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(server.stats().clients).toBe(1);
    expect(mobileWs.readyState).toBe(WebSocket.OPEN);

    mobileWs.close();
    desktopWs.close();
  });

  it("accepts trailing slash on /ws/ and deduplicates reconnects from the same clientId", async () => {
    const server = new RelayServer({ host: "127.0.0.1", port: 0, heartbeatIntervalMs: 0, maxPeersPerDesktop: 1 });
    servers.push(server);
    const { port } = await server.start();

    const desktopWs = await connectWs(`ws://127.0.0.1:${port}/ws/`);
    const regP = nextFrame(desktopWs);
    desktopWs.send(JSON.stringify({ type: "relay.register", deviceId: "dev-dedup", desktopSecret: "sec-1" }));
    expect(await regP).toEqual({ type: "relay.registered", deviceId: "dev-dedup" });

    const mobile1 = await connectWs(`ws://127.0.0.1:${port}/ws/`);
    const joined1P = nextFrame(desktopWs);
    const ready1P = nextFrame(mobile1);
    mobile1.send(JSON.stringify({ type: "relay.connect", deviceId: "dev-dedup", clientId: "same-phone" }));
    const ready1 = await ready1P;
    const joined1 = await joined1P;
    if (ready1.type !== "relay.ready" || joined1.type !== "relay.peer-joined") throw new Error("unexpected");
    expect(server.stats().clients).toBe(1);

    // 同一台手机（相同 clientId）因弱网重连：即使 maxPeersPerDesktop=1 也应先顶替旧 peer，
    // 而不是报 too_many_peers。
    const desktopEvents: RelayFrame[] = [];
    desktopWs.on("message", (raw) => {
      desktopEvents.push(JSON.parse(raw.toString()) as RelayFrame);
    });
    const oldClosedP = new Promise<number>((resolve) => {
      mobile1.once("close", (code) => resolve(code));
    });

    const mobile2 = await connectWs(`ws://127.0.0.1:${port}/ws`);
    const ready2P = nextFrame(mobile2);
    mobile2.send(JSON.stringify({ type: "relay.connect", deviceId: "dev-dedup", clientId: "same-phone" }));
    const ready2 = await ready2P;
    expect(ready2.type).toBe("relay.ready");
    expect(await oldClosedP).toBe(4005);
    expect(server.stats().clients).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(desktopEvents).toContainEqual({ type: "relay.peer-left", peerId: ready1.peerId });
    expect(desktopEvents.some((e) => e.type === "relay.peer-joined" && ready2.type === "relay.ready" && e.peerId === ready2.peerId)).toBe(true);

    mobile2.close();
    desktopWs.close();
  });
});
