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
  /** 桌面端 auth.error 的 code；用于区分可自愈的网络故障与需重新配对的配置错误 */
  errorCode?: string;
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

/** 带上桌面端错误码的连接失败，供上层区分可自愈与致命错误 */
class ChannelError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "ChannelError";
    this.code = code;
  }
}

const WS_OPEN = 1;

/**
 * 不可自愈的鉴权/配置错误：重连只会反复占用 relay 的 peer 名额，
 * 必须让用户重新配对或修正配置，因此直接停止自动重连并保留错误原因。
 */
const FATAL_AUTH_CODES = new Set([
  "e2ee_required",
  "e2ee_unavailable",
  "decrypt_failed",
  "unauthorized",
  "device_mismatch",
  "version_mismatch",
  "kicked"
]);

/** 把鉴权错误码翻译成用户可操作的提示 */
function describeAuthError(code: string, message: string): string {
  switch (code) {
    case "e2ee_required":
    case "e2ee_unavailable":
    case "decrypt_failed":
      return `${message}（请在桌面端重新复制配对链接并重新配对）`;
    case "unauthorized":
      return `${message}（配对 Token 已失效，请重新配对）`;
    case "device_mismatch":
    case "version_mismatch":
      return `${message}（请升级手机端或重新配对）`;
    case "kicked":
      return `${message}（桌面端已主动断开，请稍后重试）`;
    default:
      return message;
  }
}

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
  private lastErrorCode?: string;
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
      ...(this.lastErrorCode ? { errorCode: this.lastErrorCode } : {}),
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

  private setPhase(phase: ConnectionPhase, error?: string, errorCode?: string): void {
    this.phase = phase;
    if (error !== undefined) {
      this.lastError = error;
      this.lastErrorCode = errorCode;
    }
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
    let lastFailureCode: string | undefined;

    if (profile.lanUrl) {
      try {
        await this.tryConnectChannel("lan", profile.lanUrl, profile, lanTimeoutMs, epoch);
        return;
      } catch (err) {
        if (epoch !== this.connectEpoch || this.disposed || this.manualDisconnect) return;
        lastFailure = err instanceof Error ? err.message : String(err);
        lastFailureCode = err instanceof ChannelError ? err.code : undefined;
      }
    }

    if (profile.relayUrl) {
      try {
        await this.tryConnectChannel("relay", profile.relayUrl, profile, 6_000, epoch);
        return;
      } catch (err) {
        if (epoch !== this.connectEpoch || this.disposed || this.manualDisconnect) return;
        lastFailure = err instanceof Error ? err.message : String(err);
        lastFailureCode = err instanceof ChannelError ? err.code : undefined;
      }
    }

    if (epoch !== this.connectEpoch || this.disposed || this.manualDisconnect) return;
    // 鉴权/配置类错误重连也不会好：停在 disconnected，把原因交给 UI 提示用户重新配对。
    if (lastFailureCode && FATAL_AUTH_CODES.has(lastFailureCode)) {
      this.setPhase("disconnected", lastFailure ?? "无法连接桌面端", lastFailureCode);
      return;
    }
    this.setPhase("reconnecting", lastFailure ?? "无法连接桌面端", lastFailureCode);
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

      const fail = (message: string, code?: string) => {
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
        reject(new ChannelError(message, code));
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
              // 握手失败（如 encryptEnvelope 抛错）必须显式 fail，否则会变成
              // unhandled rejection 并白等整个 openTimeoutMs。
              await sendHello().catch((err) => fail(err instanceof Error ? err.message : String(err)));
              return;
            }
            if (outer.type === "relay.error") {
              // too_many_peers 是桌面端名额被占满，重连只会继续堆积 peer，同样不可自愈。
              const fatal = outer.code === "too_many_peers" || FATAL_AUTH_CODES.has(outer.code);
              if (!settled) {
                fail(
                  outer.code === "too_many_peers"
                    ? `${outer.message}（桌面端已连接设备过多，请断开多余设备或稍后重试）`
                    : outer.message,
                  fatal ? outer.code : undefined
                );
              } else {
                this.handleDisconnect(outer.message, fatal ? outer.code : undefined);
              }
              return;
            }
            if (outer.type === "relay.forward") {
              await this.handleAppRaw(outer.payload, settled, () => {
                if (!settled) {
                  settled = true;
                  clearTimeout(timeout);
                  resolve();
                }
              }, (msg, code) => fail(msg, code));
            }
            return;
          }

          await this.handleAppRaw(text, settled, () => {
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              resolve();
            }
          }, (msg, code) => fail(msg, code));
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
    onAuthFail: (msg: string, code?: string) => void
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
        onAuthFail("收到端到端加密帧，但本地缺少解密密钥", "decrypt_failed");
        return;
      }
      try {
        const plain = await decryptEnvelope(parsed, profile.e2eeKey);
        parsed = JSON.parse(plain);
      } catch {
        onAuthFail("端到端解密失败，请核对配对密钥", "decrypt_failed");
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
      const code = typeof frame.code === "string" ? frame.code : undefined;
      const message = code ? describeAuthError(code, frame.message) : frame.message;
      if (!alreadyAuthed) {
        onAuthFail(message, code);
      } else {
        this.handleDisconnect(message, code);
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

  private handleDisconnect(reason: string, code?: string): void {
    this.clearTimers();
    this.closeSocket();
    this.rejectAllPending(new Error(reason));
    this.channel = undefined;
    this.latencyMs = undefined;
    if (this.disposed || this.manualDisconnect) {
      this.setPhase("disconnected");
      return;
    }
    // 鉴权/配置类错误重连也不会好，停在 disconnected 并把原因交给 UI。
    if (code && FATAL_AUTH_CODES.has(code)) {
      this.setPhase("disconnected", describeAuthError(code, reason), code);
      return;
    }
    this.setPhase("reconnecting", reason, code);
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
