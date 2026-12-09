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
  relayOpenTimeoutMs?: number;
  relayReadyTimeoutMs?: number;
  relayAuthTimeoutMs?: number;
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

type HandshakeStage = "opening" | "relay_ready" | "auth";

function describeStageTimeout(channel: "lan" | "relay", stage: HandshakeStage): string {
  if (channel === "lan") {
    return stage === "opening" ? "局域网探测超时" : "局域网桌面鉴权超时";
  }
  switch (stage) {
    case "opening":
      return "中转服务器连接超时（无法连通中转地址）";
    case "relay_ready":
      return "中转握手超时（未收到 relay.ready）";
    case "auth":
      return "桌面端响应超时（中转已连上，但桌面端未回复鉴权）";
  }
}

function describeStageLabel(channel: "lan" | "relay", stage: HandshakeStage): string {
  if (channel === "lan") {
    return stage === "opening" ? "局域网建连" : "局域网鉴权";
  }
  switch (stage) {
    case "opening":
      return "中转建连";
    case "relay_ready":
      return "中转注册";
    case "auth":
      return "桌面鉴权";
  }
}

function describeSocketFailure(
  channel: "lan" | "relay",
  stage: HandshakeStage,
  ev: { code?: number; reason?: string } | undefined,
  sawError: boolean
): string {
  const reason = ev?.reason?.trim();
  if (reason) return reason;
  const codeSuffix = typeof ev?.code === "number" && ev.code > 0 ? `，关闭码 ${ev.code}` : "";
  if (sawError) {
    const prefix = channel === "lan" ? "局域网连接失败" : "中转连接失败";
    return `${prefix}（${describeStageLabel(channel, stage)}${codeSuffix}）`;
  }
  return codeSuffix ? `连接关闭（${describeStageLabel(channel, stage)}${codeSuffix}）` : "连接关闭";
}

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
  private lastActivityAt = 0;
  private pendingPingAt?: number;
  private healthProbeResolvers = new Set<() => void>();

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
    this.lastErrorCode = undefined;
    this.setPhase("disconnected");
  }

  /**
   * 主动探测当前已建立的连接是否仍然存活（常用于 App 从后台切回前台时，
   * 避免无条件断连重连，又能快速发现手机休眠/切网后的半开连接）。
   */
  async probeHealth(timeoutMs = 3_000): Promise<boolean> {
    if (this.phase !== "connected" || !this.socket || this.socket.readyState !== WS_OPEN) {
      return false;
    }
    const targetSocket = this.socket;
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.healthProbeResolvers.delete(onAlive);
        resolve(ok);
      };
      const onAlive = () => finish(true);
      const timer = setTimeout(() => {
        if (!done && this.socket === targetSocket && this.phase === "connected") {
          this.handleDisconnect("连接心跳超时");
        }
        finish(false);
      }, timeoutMs);

      this.healthProbeResolvers.add(onAlive);
      void this.sendAppFrame({ type: "ping", ts: Date.now() }).catch(() => {
        if (!done && this.socket === targetSocket && this.phase === "connected") {
          this.handleDisconnect("连接探测失败");
        }
        finish(false);
      });
    });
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
    this.pendingPingAt = undefined;
    this.healthProbeResolvers.clear();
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

    const lanTimeoutMs = this.options.lanTimeoutMs ?? 1_200;
    const relayOpenTimeoutMs = this.options.relayOpenTimeoutMs ?? 10_000;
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
        await this.tryConnectChannel("relay", profile.relayUrl, profile, relayOpenTimeoutMs, epoch);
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
      let stage: HandshakeStage = "opening";
      let sawError = false;
      let stageTimer: ReturnType<typeof setTimeout> | undefined;
      let errorFallbackTimer: ReturnType<typeof setTimeout> | undefined;
      let sock: WebSocketLike;
      try {
        sock = this.createSocket(url);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      const clearHandshakeTimers = () => {
        if (stageTimer) {
          clearTimeout(stageTimer);
          stageTimer = undefined;
        }
        if (errorFallbackTimer) {
          clearTimeout(errorFallbackTimer);
          errorFallbackTimer = undefined;
        }
      };

      const fail = (message: string, code?: string) => {
        if (settled) return;
        settled = true;
        clearHandshakeTimers();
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

      const armStageTimeout = (nextStage: HandshakeStage, ms: number) => {
        stage = nextStage;
        if (stageTimer) clearTimeout(stageTimer);
        stageTimer = setTimeout(() => {
          fail(describeStageTimeout(channel, stage));
        }, ms);
      };

      const relayReadyTimeoutMs = this.options.relayReadyTimeoutMs ?? 5_000;
      const relayAuthTimeoutMs = this.options.relayAuthTimeoutMs ?? 10_000;
      armStageTimeout("opening", openTimeoutMs);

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
          // 局域网 TCP 已通后给足桌面端组装 bootstrap 与 E2EE 加密的时间
          armStageTimeout("auth", Math.max(openTimeoutMs, 3_000));
          void sendHello().catch((err) => fail(err instanceof Error ? err.message : String(err)));
        } else {
          armStageTimeout("relay_ready", relayReadyTimeoutMs);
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
              if (!settled) {
                armStageTimeout("auth", relayAuthTimeoutMs);
              }
              // 握手失败（如 encryptEnvelope 抛错）必须显式 fail，否则会变成
              // unhandled rejection 并白等超时。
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
                  clearHandshakeTimers();
                  resolve();
                }
              }, (msg, code) => fail(msg, code));
            }
            return;
          }

          await this.handleAppRaw(text, settled, () => {
            if (!settled) {
              settled = true;
              clearHandshakeTimers();
              resolve();
            }
          }, (msg, code) => fail(msg, code));
        })();
      };

      sock.onerror = () => {
        if (settled) return;
        sawError = true;
        // 浏览器 / Android WebView 通常会在 onerror 后紧接着触发 onclose 并附带关闭码；
        // 稍等片刻让 onclose 携带更具体的诊断信息，若未收到则兜底失败。
        if (!errorFallbackTimer) {
          errorFallbackTimer = setTimeout(() => {
            fail(describeSocketFailure(channel, stage, undefined, true));
          }, 150);
        }
      };

      sock.onclose = (ev) => {
        if (!settled) {
          fail(describeSocketFailure(channel, stage, ev, sawError));
          return;
        }
        if (this.socket === sock) {
          this.handleDisconnect(ev.reason || (ev.code ? `连接断开（关闭码 ${ev.code}）` : "连接断开"));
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

    this.lastActivityAt = Date.now();
    this.pendingPingAt = undefined;
    if (this.healthProbeResolvers.size > 0) {
      for (const resolveProbe of [...this.healthProbeResolvers]) resolveProbe();
    }

    if (frame.type === "auth.ok") {
      this.e2eeActive = frame.e2ee;
      this.reconnectBackoffMs = 1200;
      this.lastError = undefined;
      this.lastErrorCode = undefined;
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
    this.lastActivityAt = Date.now();
    this.pendingPingAt = undefined;
    // Trigger an immediate initial RTT measurement
    void this.sendAppFrame({ type: "ping", ts: Date.now() }).catch(() => {});
    this.heartbeatTimer = setInterval(() => {
      if (this.phase !== "connected" || this.socket?.readyState !== WS_OPEN) return;
      // 若上一轮 ping 在整整一个心跳周期内没有任何回包，说明底层 TCP 已半开假死，主动断连重建。
      if (this.pendingPingAt !== undefined && this.lastActivityAt < this.pendingPingAt) {
        this.handleDisconnect("连接心跳超时");
        return;
      }
      this.pendingPingAt = Date.now();
      void this.sendAppFrame({ type: "ping", ts: this.pendingPingAt }).catch(() => {});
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
