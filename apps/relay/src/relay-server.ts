import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { RelayFrame } from "@catmobile/protocol";

export interface RelayServerOptions {
  host?: string;
  port?: number;
  accessKey?: string;
  maxPayloadBytes?: number;
  maxPeersPerDesktop?: number;
  heartbeatIntervalMs?: number;
  log?: (message: string) => void;
}

interface DesktopEntry {
  deviceId: string;
  desktopSecret: string;
  desktopName?: string;
  ws: WebSocket;
  peers: Map<string, PeerEntry>;
  registeredAt: number;
}

interface PeerEntry {
  peerId: string;
  clientId: string;
  deviceId: string;
  ws: WebSocket;
  connectedAt: number;
}

interface SocketMeta {
  alive: boolean;
  role?: "desktop" | "peer";
  deviceId?: string;
  peerId?: string;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function rawToString(raw: RawData): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  return raw.toString("utf8");
}

function sendJson(ws: WebSocket, frame: RelayFrame): boolean {
  if (ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

export class RelayServer {
  private readonly host: string;
  private readonly port: number;
  private readonly accessKey?: string;
  private readonly maxPayloadBytes: number;
  private readonly maxPeersPerDesktop: number;
  private readonly heartbeatIntervalMs: number;
  private readonly log: (message: string) => void;

  private httpServer?: Server;
  private wss?: WebSocketServer;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private startedAt = Date.now();

  private readonly desktops = new Map<string, DesktopEntry>();
  private readonly socketMeta = new Map<WebSocket, SocketMeta>();

  constructor(options: RelayServerOptions = {}) {
    this.host = options.host ?? "0.0.0.0";
    this.port = options.port ?? 8787;
    this.accessKey = options.accessKey?.trim() || undefined;
    this.maxPayloadBytes = options.maxPayloadBytes ?? 25 * 1024 * 1024;
    this.maxPeersPerDesktop = options.maxPeersPerDesktop ?? 8;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000;
    this.log = options.log ?? (() => {});
  }

  stats(): { desktops: number; clients: number; uptimeSec: number } {
    let clients = 0;
    for (const d of this.desktops.values()) clients += d.peers.size;
    return {
      desktops: this.desktops.size,
      clients,
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000)
    };
  }

  async start(): Promise<{ host: string; port: number }> {
    if (this.httpServer) {
      const addr = this.httpServer.address();
      const port = typeof addr === "object" && addr ? addr.port : this.port;
      return { host: this.host, port };
    }

    this.startedAt = Date.now();
    this.httpServer = createServer((req, res) => this.handleHttp(req, res));
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: this.maxPayloadBytes
    });

    this.httpServer.on("upgrade", (req, socket, head) => {
      const rawPath = (req.url ?? "/").split("?")[0] ?? "/";
      const pathname = rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : rawPath;
      if (pathname !== "/ws" && pathname !== "/") {
        this.log(`[relay] rejected upgrade on path: ${rawPath}`);
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws);
      });
    });

    if (this.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => this.sweepHeartbeats(), this.heartbeatIntervalMs);
    }

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.httpServer?.off("listening", onListen);
        reject(err);
      };
      const onListen = () => {
        this.httpServer?.off("error", onError);
        resolve();
      };
      this.httpServer!.once("error", onError);
      this.httpServer!.once("listening", onListen);
      this.httpServer!.listen(this.port, this.host);
    });

    const addr = this.httpServer.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : this.port;
    this.log(`[relay] listening on ${this.host}:${boundPort}`);
    return { host: this.host, port: boundPort };
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    for (const ws of this.socketMeta.keys()) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    this.socketMeta.clear();
    this.desktops.clear();
    if (this.wss) {
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = undefined;
    }
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
      this.httpServer = undefined;
    }
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";
    if (req.method === "GET" && pathname === "/healthz") {
      const body = JSON.stringify({ ok: true, ...this.stats() });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(body);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  }

  private sweepHeartbeats(): void {
    for (const [ws, meta] of this.socketMeta.entries()) {
      if (!meta.alive) {
        this.log(
          `[relay] heartbeat timeout, terminating ${meta.role ?? "unknown"}${meta.deviceId ? ` device=${meta.deviceId}` : ""}${meta.peerId ? ` peer=${meta.peerId}` : ""}`
        );
        ws.terminate();
        continue;
      }
      meta.alive = false;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.ping();
        } catch {
          ws.terminate();
        }
      }
    }
  }

  private handleConnection(ws: WebSocket): void {
    this.socketMeta.set(ws, { alive: true });
    ws.on("pong", () => {
      const meta = this.socketMeta.get(ws);
      if (meta) meta.alive = true;
    });
    ws.on("ping", () => {
      const meta = this.socketMeta.get(ws);
      if (meta) meta.alive = true;
    });
    ws.on("message", (raw) => this.handleMessage(ws, raw));
    ws.on("close", () => this.handleClose(ws));
    ws.on("error", () => {
      // handled on close
    });
  }

  private handleMessage(ws: WebSocket, raw: RawData): void {
    const meta = this.socketMeta.get(ws);
    if (!meta) return;
    meta.alive = true;

    let frame: RelayFrame;
    try {
      frame = JSON.parse(rawToString(raw)) as RelayFrame;
    } catch {
      sendJson(ws, { type: "relay.error", code: "bad_json", message: "无效 JSON 帧" });
      return;
    }
    if (!frame || typeof frame !== "object" || typeof frame.type !== "string") {
      sendJson(ws, { type: "relay.error", code: "bad_frame", message: "无效 Relay 帧" });
      return;
    }

    switch (frame.type) {
      case "relay.register":
        this.onRegister(ws, meta, frame);
        break;
      case "relay.connect":
        this.onMobileConnect(ws, meta, frame);
        break;
      case "relay.forward":
        this.onForward(ws, meta, frame);
        break;
      case "relay.kick":
        this.onKick(meta, frame);
        break;
      default:
        sendJson(ws, { type: "relay.error", code: "unsupported", message: `未知帧类型: ${frame.type}` });
        break;
    }
  }

  private onRegister(
    ws: WebSocket,
    meta: SocketMeta,
    frame: Extract<RelayFrame, { type: "relay.register" }>
  ): void {
    const deviceId = frame.deviceId?.trim();
    const desktopSecret = frame.desktopSecret?.trim();
    if (!deviceId || !desktopSecret) {
      sendJson(ws, { type: "relay.error", code: "invalid_register", message: "缺少 deviceId 或 desktopSecret" });
      return;
    }
    if (this.accessKey && !safeEqual(frame.accessKey ?? "", this.accessKey)) {
      sendJson(ws, { type: "relay.error", code: "unauthorized", message: "Relay accessKey 校验失败" });
      ws.close(4001, "unauthorized");
      return;
    }

    const existing = this.desktops.get(deviceId);
    if (existing) {
      if (!safeEqual(existing.desktopSecret, desktopSecret)) {
        sendJson(ws, { type: "relay.error", code: "secret_mismatch", message: "deviceId 已被其他密钥占用" });
        ws.close(4003, "secret_mismatch");
        return;
      }
      // Replace old desktop connection seamlessly; notify & clear stale peers
      for (const peer of existing.peers.values()) {
        // 清掉 meta，否则这些 socket 关闭时 handleClose 会对新桌面连接误发 peer-left。
        const peerMeta = this.socketMeta.get(peer.ws);
        if (peerMeta) {
          peerMeta.role = undefined;
          peerMeta.deviceId = undefined;
          peerMeta.peerId = undefined;
        }
        try {
          peer.ws.close(4002, "desktop_reconnected");
        } catch {
          // ignore
        }
      }
      existing.peers.clear();
      const oldWs = existing.ws;
      this.socketMeta.delete(oldWs);
      try {
        oldWs.terminate();
      } catch {
        // ignore
      }
    }

    const entry: DesktopEntry = {
      deviceId,
      desktopSecret,
      desktopName: frame.desktopName?.trim() || undefined,
      ws,
      peers: new Map(),
      registeredAt: Date.now()
    };
    this.desktops.set(deviceId, entry);
    meta.role = "desktop";
    meta.deviceId = deviceId;
    sendJson(ws, { type: "relay.registered", deviceId });
    this.log(`[relay] desktop registered: ${deviceId}`);
  }

  private onMobileConnect(
    ws: WebSocket,
    meta: SocketMeta,
    frame: Extract<RelayFrame, { type: "relay.connect" }>
  ): void {
    const deviceId = frame.deviceId?.trim();
    const explicitClientId = frame.clientId?.trim();
    const clientId = explicitClientId || randomUUID();
    if (!deviceId) {
      sendJson(ws, { type: "relay.error", code: "invalid_connect", message: "缺少 deviceId" });
      return;
    }
    const desktop = this.desktops.get(deviceId);
    if (!desktop || desktop.ws.readyState !== WebSocket.OPEN) {
      this.log(`[relay] peer connect rejected (desktop_offline): device=${deviceId} client=${clientId}`);
      sendJson(ws, { type: "relay.error", code: "desktop_offline", message: "目标桌面端当前未在线" });
      return;
    }

    // 同一 clientId 重连时先顶替旧连接（常见于手机切换 Wi-Fi/5G 或弱网超时重试留下的半开 peer），
    // 防止单台手机反复重连把 maxPeersPerDesktop 占满。
    if (explicitClientId) {
      for (const [oldPeerId, oldPeer] of desktop.peers.entries()) {
        if (oldPeer.clientId !== explicitClientId) continue;
        desktop.peers.delete(oldPeerId);
        const oldMeta = this.socketMeta.get(oldPeer.ws);
        if (oldMeta) {
          oldMeta.role = undefined;
          oldMeta.deviceId = undefined;
          oldMeta.peerId = undefined;
        }
        sendJson(desktop.ws, { type: "relay.peer-left", peerId: oldPeerId });
        try {
          oldPeer.ws.close(4005, "client_reconnected");
        } catch {
          // ignore
        }
        this.log(`[relay] replaced stale peer for client=${explicitClientId}: old=${oldPeerId}`);
      }
    }

    if (desktop.peers.size >= this.maxPeersPerDesktop) {
      this.log(`[relay] peer connect rejected (too_many_peers): device=${deviceId} client=${clientId} count=${desktop.peers.size}`);
      sendJson(ws, { type: "relay.error", code: "too_many_peers", message: "当前设备连接数已达上限" });
      return;
    }

    const peerId = `p_${randomUUID()}`;
    const peer: PeerEntry = {
      peerId,
      clientId,
      deviceId,
      ws,
      connectedAt: Date.now()
    };
    desktop.peers.set(peerId, peer);
    meta.role = "peer";
    meta.deviceId = deviceId;
    meta.peerId = peerId;

    if (!sendJson(desktop.ws, { type: "relay.peer-joined", peerId })) {
      desktop.peers.delete(peerId);
      meta.role = undefined;
      meta.deviceId = undefined;
      meta.peerId = undefined;
      this.log(`[relay] failed to notify desktop on peer join: device=${deviceId}`);
      sendJson(ws, { type: "relay.error", code: "desktop_offline", message: "目标桌面端当前未在线" });
      return;
    }
    sendJson(ws, { type: "relay.ready", deviceId, peerId });
    this.log(`[relay] peer joined: device=${deviceId} peer=${peerId} client=${clientId} (peers=${desktop.peers.size})`);
  }

  private onForward(
    ws: WebSocket,
    meta: SocketMeta,
    frame: Extract<RelayFrame, { type: "relay.forward" }>
  ): void {
    if (!meta.deviceId || typeof frame.payload !== "string") return;
    const desktop = this.desktops.get(meta.deviceId);
    if (!desktop || desktop.ws.readyState !== WebSocket.OPEN) {
      if (meta.role === "peer") {
        sendJson(ws, { type: "relay.error", code: "desktop_offline", message: "目标桌面端当前未在线" });
      }
      return;
    }

    if (meta.role === "peer" && meta.peerId) {
      const ok = sendJson(desktop.ws, {
        type: "relay.forward",
        peerId: meta.peerId,
        payload: frame.payload
      });
      if (!ok) {
        sendJson(ws, { type: "relay.error", code: "desktop_offline", message: "目标桌面端连接已中断" });
      }
      return;
    }

    if (meta.role === "desktop" && frame.peerId) {
      const peer = desktop.peers.get(frame.peerId);
      if (peer) {
        sendJson(peer.ws, {
          type: "relay.forward",
          payload: frame.payload
        });
      }
    }
  }

  private onKick(meta: SocketMeta, frame: Extract<RelayFrame, { type: "relay.kick" }>): void {
    // 只有桌面端可以踢掉自己的 peer；手机端不能借 relay.kick 断开其他设备。
    if (meta.role !== "desktop" || !meta.deviceId || typeof frame.peerId !== "string") return;
    const desktop = this.desktops.get(meta.deviceId);
    if (!desktop) return;
    const peer = desktop.peers.get(frame.peerId);
    if (!peer) return;
    desktop.peers.delete(frame.peerId);
    const peerMeta = this.socketMeta.get(peer.ws);
    if (peerMeta) {
      peerMeta.role = undefined;
      peerMeta.deviceId = undefined;
      peerMeta.peerId = undefined;
    }
    try {
      sendJson(peer.ws, { type: "relay.error", code: "kicked", message: "桌面端已断开该连接" });
      peer.ws.close(4004, "kicked");
    } catch {
      // ignore
    }
    this.log(`[relay] desktop kicked peer: ${frame.peerId}`);
  }

  private handleClose(ws: WebSocket): void {
    const meta = this.socketMeta.get(ws);
    this.socketMeta.delete(ws);
    if (!meta || !meta.deviceId) return;

    const desktop = this.desktops.get(meta.deviceId);
    if (!desktop) return;

    if (meta.role === "desktop" && desktop.ws === ws) {
      this.desktops.delete(meta.deviceId);
      for (const peer of desktop.peers.values()) {
        try {
          sendJson(peer.ws, { type: "relay.error", code: "desktop_offline", message: "桌面端已断开连接" });
          peer.ws.close(4000, "desktop_disconnected");
        } catch {
          // ignore
        }
      }
      desktop.peers.clear();
      this.log(`[relay] desktop disconnected: ${meta.deviceId}`);
      return;
    }

    if (meta.role === "peer" && meta.peerId) {
      if (desktop.peers.delete(meta.peerId)) {
        sendJson(desktop.ws, { type: "relay.peer-left", peerId: meta.peerId });
        this.log(`[relay] peer left: device=${meta.deviceId} peer=${meta.peerId} (peers=${desktop.peers.size})`);
      }
    }
  }
}
