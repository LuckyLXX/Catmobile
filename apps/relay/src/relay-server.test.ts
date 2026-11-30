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

  it("rejects unauthorized desktop when accessKey is set and reports offline desktops", async () => {
    const server = new RelayServer({ host: "127.0.0.1", port: 0, accessKey: "top-secret", heartbeatIntervalMs: 0 });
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
});
