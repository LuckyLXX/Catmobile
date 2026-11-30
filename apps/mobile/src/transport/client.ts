import {
  decryptEnvelope,
  encryptEnvelope,
  isEncryptedEnvelope,
  type ClientAppFrame,
  type RelayFrame,
  type RemoteBootstrap,
  type RemoteEventName,
  type RemoteEventSchema,
  type RemoteRpcMethod,
  type RemoteRpcSchema,
  type ServerAppFrame
} from "@catmobile/protocol";

export interface DesktopProfile {
  deviceId: string;
  desktopName: string;
  token: string;
  lanUrl?: string;
  relayUrl?: string;
  e2eeKey?: string;
}

export type ConnectionPhase = "disconnected" | "connecting" | "reconnecting" | "connected";
export type ActiveChannelKind = "lan" | "relay" | undefined;

export interface ConnectionStatusInfo {
  phase: ConnectionPhase;
  channel: ActiveChannelKind;
  latencyMs?: number;
  error?: string;
  e2ee: boolean;
}

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface DualChannelClientOptions {
  clientId: string;
  clientName: string;
  lanTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  WebSocketImpl?: new (url: string) => WebSocketLike;
  onStatusChange?: (status: ConnectionStatusInfo) => void;
  onBootstrap?: (bootstrap: RemoteBootstrap, info: { desktopName: string; version: string; e2ee: boolean }) => void;
  onEvent?: <E extends RemoteEventName>(event: E, data: RemoteEventSchema[E]) => void;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const WS_OPEN = 1;

function nextId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function rawDataToText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  return String(data);
}

export class DualChannelClient {
  private readonly options: DualChannelClientOptions;
  private profile?: DesktopProfile;
  private socket?: WebSocketLike;
  private channel: ActiveChannelKind;
  private phase: ConnectionPhase = "disconnected";
  private latencyMs?: number;
  private lastError?: string;
  private e2eeActive = false;

  private disposed = false;
  private manualDisconnect = false;
  private connectEpoch = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectBackoffMs = 1200;
  private heartbeatTimer?: ReturnType<typeof setInterval>;

  private readonly pendingRpcs = new Map<string, PendingRpc>();

  constructor(options: DualChannelClientOptions) {
    this.options = options;
  }

  getStatus(): ConnectionStatusInfo {
    return {
      phase: this.phase,
      channel: this.channel,
      latencyMs: this.latencyMs,
      error: this.lastError,
      e2ee: this.e2eeActive
    };
  }

  async connect(profile: DesktopProfile): Promise<void> {
    this.profile = profile;
    this.disposed = false;
    this.manualDisconnect = false;
    this.reconnectBackoffMs = 1200;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    await this.establishConnection("connecting");
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.connectEpoch += 1;
    this.clearTimers();
    this.closeSocket();
    this.rejectAllPending(new Error("连接已手动断开"));
    this.channel = undefined;
    this.latencyMs = undefined;
    this.lastError = undefined;
    this.setPhase("disconnected");
  }

  dispose(): void {
    this.disposed = true;
    this.disconnect();
  }

  async rpc<M extends RemoteRpcMethod>(
    method: M,
    params: RemoteRpcSchema[M]["params"],
    timeoutMs = 15_000
  ): Promise<RemoteRpcSchema[M]["result"]> {
    if (!this.socket || this.socket.readyState !== WS_OPEN || this.phase !== "connected") {
      throw new Error("当前未连接到桌面端");
    }
    const reqId = nextId("rpc");
    return new Promise<RemoteRpcSchema[M]["result"]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(reqId);
        reject(new Error(`请求 ${method} 超时`));
      }, timeoutMs);
      this.pendingRpcs.set(reqId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      });
      void this.sendAppFrame({
        type: "rpc.req",
        reqId,
        method,
        params
      } as ClientAppFrame).catch((err) => {
        clearTimeout(timer);
        this.pendingRpcs.delete(reqId);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  private setPhase(phase: ConnectionPhase, error?: string): void {
    this.phase = phase;
    if (error !== undefined) this.lastError = error;
    this.options.onStatusChange?.(this.getStatus());
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private closeSocket(): void {
    const s = this.socket;
    this.socket = undefined;
    if (!s) return;
    s.onopen = null;
    s.onmessage = null;
    s.onclose = null;
    s.onerror = null;
    try {
      s.close(1000, "client_close");
    } catch {
      // ignore
    }
  }

  private rejectAllPending(err: Error): void {
    for (const p of this.pendingRpcs.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pendingRpcs.clear();
  }

  private createSocket(url: string): WebSocketLike {
    const Impl = this.options.WebSocketImpl ?? (globalThis.WebSocket as unknown as new (url: string) => WebSocketLike);
    if (!Impl) throw new Error("当前环境不支持 WebSocket");
    return new Impl(url);
  }

  private async establishConnection(initialPhase: "connecting" | "reconnecting"): Promise<void> {
    const profile = this.profile;
    if (!profile) return;
    const epoch = ++this.connectEpoch;
    this.closeSocket();
    this.clearTimers();
    this.channel = undefined;
    this.lastError = undefined;
    this.setPhase(initialPhase);

    const lanTimeoutMs = this.options.lanTimeoutMs ?? 700;
    let lastFailure: string | undefined;

    if (profile.lanUrl) {
      try {
        await this.tryConnectChannel("lan", profile.lanUrl, profile, lanTimeoutMs, epoch);
        return;
      } catch (err) {
        if (epoch !== this.connectEpoch || this.disposed || this.manualDisconnect) return;
        lastFailure = err instanceof Error ? err.message : String(err);
      }
    }

    if (profile.relayUrl) {
      try {
        await this.tryConnectChannel("relay", profile.relayUrl, profile, 6_000, epoch);
        return;
      } catch (err) {
        if (epoch !== this.connectEpoch || this.disposed || this.manualDisconnect) return;
        lastFailure = err instanceof Error ? err.message : String(err);
      }
    }

    if (epoch !== this.connectEpoch || this.disposed || this.manualDisconnect) return;
    this.setPhase("reconnecting", lastFailure ?? "无法连接桌面端");
    this.scheduleReconnect();
  }

  private tryConnectChannel(
    channel: "lan" | "relay",
    url: string,
    profile: DesktopProfile,
    openTimeoutMs: number,
    epoch: number
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let sock: WebSocketLike;
      try {
        sock = this.createSocket(url);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (this.socket === sock) this.closeSocket();
        else {
          sock.onopen = null;
          sock.onmessage = null;
          sock.onclose = null;
          sock.onerror = null;
          try { sock.close(); } catch { /* ignore */ }
        }
        reject(new Error(message));
      };

      const timeout = setTimeout(() => {
        fail(channel === "lan" ? "局域网探测超时" : "中转连接超时");
      }, openTimeoutMs);

      const sendHello = async () => {
        const hello: ClientAppFrame = {
          type: "auth.hello",
          v: 1,
          deviceId: profile.deviceId,
          token: profile.token,
          clientId: this.options.clientId,
          clientName: this.options.clientName
        };
        await this.sendFrameOn(sock, channel, profile, hello);
      };

      sock.onopen = () => {
        if (epoch !== this.connectEpoch || settled) {
          try { sock.close(); } catch { /* ignore */ }
          return;
        }
        this.socket = sock;
        this.channel = channel;
        if (channel === "lan") {
          void sendHello().catch((err) => fail(err instanceof Error ? err.message : String(err)));
        } else {
          const connectFrame: RelayFrame = {
            type: "relay.connect",
            deviceId: profile.deviceId,
            clientId: this.options.clientId
          };
          sock.send(JSON.stringify(connectFrame));
        }
      };

      sock.onmessage = (ev) => {
        const text = rawDataToText(ev.data);
        void (async () => {
          if (channel === "relay") {
            let outer: RelayFrame;
            try {
              outer = JSON.parse(text) as RelayFrame;
            } catch {
              return;
            }
            if (outer.type === "relay.ready") {
              await sendHello();
              return;
            }
            if (outer.type === "relay.error") {
              if (!settled) fail(outer.message);
              else this.handleDisconnect(outer.message);
              return;
            }
            if (outer.type === "relay.forward") {
              await this.handleAppRaw(outer.payload, settled, () => {
                if (!settled) {
                  settled = true;
                  clearTimeout(timeout);
                  resolve();
                }
              }, fail);
            }
            return;
          }

          await this.handleAppRaw(text, settled, () => {
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              resolve();
            }
          }, fail);
        })();
      };

      sock.onerror = () => {
        if (!settled) fail(channel === "lan" ? "局域网连接失败" : "中转连接失败");
      };

      sock.onclose = (ev) => {
        if (!settled) {
          fail(ev.reason || "连接关闭");
          return;
        }
        if (this.socket === sock) {
          this.handleDisconnect(ev.reason || "连接断开");
        }
      };
    });
  }

  private async handleAppRaw(
    raw: string,
    alreadyAuthed: boolean,
    onAuthOk: () => void,
    onAuthFail: (msg: string) => void
  ): Promise<void> {
    const profile = this.profile;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    if (isEncryptedEnvelope(parsed)) {
      if (!profile?.e2eeKey) {
        onAuthFail("收到端到端加密帧，但本地缺少解密密钥");
        return;
      }
      try {
        const plain = await decryptEnvelope(parsed, profile.e2eeKey);
        parsed = JSON.parse(plain);
      } catch {
        onAuthFail("端到端解密失败，请核对配对密钥");
        return;
      }
    }

    const frame = parsed as ServerAppFrame;
    if (!frame || typeof frame !== "object" || typeof frame.type !== "string") return;

    if (frame.type === "auth.ok") {
      this.e2eeActive = frame.e2ee;
      this.reconnectBackoffMs = 1200;
      this.setPhase("connected", undefined);
      this.startHeartbeat();
      onAuthOk();
      this.options.onBootstrap?.(frame.bootstrap, {
        desktopName: frame.desktopName,
        version: frame.version,
        e2ee: frame.e2ee
      });
      return;
    }

    if (frame.type === "auth.error") {
      if (!alreadyAuthed) {
        onAuthFail(frame.message);
      } else {
        this.handleDisconnect(frame.message);
      }
      return;
    }

    if (frame.type === "pong") {
      this.latencyMs = Math.max(1, Date.now() - frame.ts);
      this.options.onStatusChange?.(this.getStatus());
      return;
    }

    if (frame.type === "rpc.res") {
      const pending = this.pendingRpcs.get(frame.reqId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRpcs.delete(frame.reqId);
        if (frame.ok) pending.resolve(frame.result);
        else pending.reject(new Error(frame.error));
      }
      return;
    }

    if (frame.type === "event") {
      this.options.onEvent?.(frame.event, frame.data as never);
    }
  }

  private async sendAppFrame(frame: ClientAppFrame): Promise<void> {
    if (!this.socket || !this.channel || !this.profile) {
      throw new Error("未建立连接");
    }
    await this.sendFrameOn(this.socket, this.channel, this.profile, frame);
  }

  private async sendFrameOn(
    sock: WebSocketLike,
    channel: "lan" | "relay",
    profile: DesktopProfile,
    frame: ClientAppFrame
  ): Promise<void> {
    let payload = JSON.stringify(frame);
    if (profile.e2eeKey) {
      payload = JSON.stringify(await encryptEnvelope(payload, profile.e2eeKey));
    }
    if (channel === "relay") {
      sock.send(JSON.stringify({ type: "relay.forward", payload } satisfies RelayFrame));
    } else {
      sock.send(payload);
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    const interval = this.options.heartbeatIntervalMs ?? 20_000;
    if (interval <= 0) return;
    // Trigger an immediate initial RTT measurement
    void this.sendAppFrame({ type: "ping", ts: Date.now() }).catch(() => {});
    this.heartbeatTimer = setInterval(() => {
      if (this.phase === "connected" && this.socket?.readyState === WS_OPEN) {
        void this.sendAppFrame({ type: "ping", ts: Date.now() }).catch(() => {});
      }
    }, interval);
  }

  private handleDisconnect(reason: string): void {
    this.clearTimers();
    this.closeSocket();
    this.rejectAllPending(new Error(reason));
    this.channel = undefined;
    this.latencyMs = undefined;
    if (this.disposed || this.manualDisconnect) {
      this.setPhase("disconnected");
      return;
    }
    this.setPhase("reconnecting", reason);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.manualDisconnect || this.reconnectTimer) return;
    const delay = this.reconnectBackoffMs;
    this.reconnectBackoffMs = Math.min(20_000, Math.round(this.reconnectBackoffMs * 1.7));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.disposed && !this.manualDisconnect) {
        void this.establishConnection("reconnecting");
      }
    }, delay);
  }
}
