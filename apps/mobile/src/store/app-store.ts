import { create } from "zustand";
import {
  applyRemoteSessionPatch,
  parsePairingUri,
  type RemoteAutomationSnapshot,
  type RemoteBootstrap,
  type RemoteDirectoryListing,
  type RemoteFilePreview,
  type RemoteFileSearchEntry,
  type RemoteImageAttachment,
  type RemoteModelOption,
  type RemotePermissionDecision,
  type RemotePermissionRequest,
  type RemoteQuestionRequest,
  type RemoteSessionSnapshot,
  type RemoteSessionSummary,
  type RemoteSshEvent,
  type RemoteSshHostSummary,
  type RemoteTerminalEvent,
  type RemoteThinkingLevel,
  type RemoteWorkspaceInfo
} from "@catmobile/protocol";
import {
  DualChannelClient,
  type ConnectionStatusInfo,
  type DesktopProfile
} from "../transport/client";
import { DEMO_BOOTSTRAP, DEMO_SESSION_SNAPSHOT } from "../transport/demo-data";
import { hapticLight, notifyPendingAction, syncStatusBarTheme } from "../transport/native";

export type MainTab = "sessions" | "approvals" | "automation" | "files" | "terminal";
export type ActiveRoute = MainTab | "chat" | "pairing";

const PROFILES_KEY = "catmobile.profiles.v1";
const THEME_KEY = "catmobile.theme.v1";
const CLIENT_ID_KEY = "catmobile.clientId.v1";

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage limits
  }
}

function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_KEY);
    if (existing) return existing;
    const id = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(CLIENT_ID_KEY, id);
    return id;
  } catch {
    return `m_${Date.now().toString(36)}`;
  }
}

export interface MobileAppState {
  theme: "dark" | "light";
  route: ActiveRoute;
  profiles: DesktopProfile[];
  activeDeviceId?: string;
  demoMode: boolean;
  connection: ConnectionStatusInfo;
  desktopName: string;
  desktopVersion: string;
  toast?: string;

  sessions: RemoteSessionSummary[];
  activeDesktopSessionId?: string;
  currentSessionId?: string;
  snapshots: Record<string, RemoteSessionSnapshot>;
  models: RemoteModelOption[];
  permissions: RemotePermissionRequest[];
  questions: RemoteQuestionRequest[];
  automation: RemoteAutomationSnapshot;
  workspaces: RemoteWorkspaceInfo[];
  sshHosts: RemoteSshHostSummary[];

  // File browser state
  selectedWorkspace?: string;
  currentListing?: RemoteDirectoryListing;
  fileSearchResults?: RemoteFileSearchEntry[];
  filePreview?: RemoteFilePreview;
  chatDraftCite?: string;

  // Terminal / SSH event listeners
  terminalBuffers: Record<string, string>;
  sshBuffers: Record<string, string>;
  sshStatuses: Record<string, "connecting" | "connected" | "closed">;
  sshFingerprints: Record<string, { terminalId: string; hostId: string; fingerprint: string }>;
  sshPasswordPrompts: Record<string, Extract<RemoteSshEvent, { type: "password-required" }>>;

  init(): void;
  setTheme(theme: "dark" | "light"): void;
  setRoute(route: ActiveRoute): void;
  showToast(message: string): void;

  pairWithUri(uri: string): Promise<void>;
  saveAndConnectProfile(profile: DesktopProfile): Promise<void>;
  removeProfile(deviceId: string): void;
  connectSavedProfile(deviceId: string): Promise<void>;
  reconnect(): void;
  handleAppResume(): Promise<void>;
  enterDemoMode(): void;

  openSession(sessionId: string): Promise<void>;
  createBackgroundSession(workspace?: string): Promise<void>;
  sendPrompt(sessionId: string, text: string, attachments?: RemoteImageAttachment[]): Promise<void>;
  queuePrompt(sessionId: string, text: string, attachments?: RemoteImageAttachment[]): Promise<void>;
  abortSession(sessionId: string): Promise<void>;
  killExecution(sessionId: string, executionId: string): Promise<void>;
  setSessionModel(sessionId: string, provider: string, id: string): Promise<void>;
  setSessionThinking(sessionId: string, level: RemoteThinkingLevel): Promise<void>;

  resolvePermission(id: string, decision: RemotePermissionDecision): Promise<void>;
  resolveQuestion(id: string, answers?: string[], model?: { provider: string; id: string }): Promise<void>;

  toggleAutomation(id: string, enabled: boolean, agentId?: string): Promise<void>;
  runAutomation(id: string, agentId?: string): Promise<void>;
  dispatchAutomation(name: string, prompt: string, workspace: string): Promise<void>;
  reviewAutomationRun(runId: string, reviewState: "approved" | "pending"): Promise<void>;
  rejectAutomationRun(runId: string, feedback: string): Promise<void>;
  fetchRunTranscript(runId?: string, sessionId?: string): Promise<{ messages: RemoteSessionSnapshot["messages"]; live?: boolean }>;

  loadDirectory(workspace: string, relativePath?: string): Promise<void>;
  searchFiles(workspace: string, query: string): Promise<void>;
  previewFile(workspace: string, relativePath: string): Promise<void>;
  citeFileToChat(relativePath: string): void;

  createPty(terminalId: string, cols: number, rows: number, cwd?: string): Promise<void>;
  sendPtyInput(terminalId: string, data: string): Promise<void>;
  resizePty(terminalId: string, cols: number, rows: number): Promise<void>;
  killPty(terminalId: string): Promise<void>;

  connectSsh(params: {
    terminalId: string;
    hostId: string;
    cols: number;
    rows: number;
    trustFingerprint?: boolean;
    password?: string;
    rememberPassword?: boolean;
  }): Promise<void>;
  sendSshInput(terminalId: string, data: string): Promise<void>;
  resizeSsh(terminalId: string, cols: number, rows: number): Promise<void>;
  killSsh(terminalId: string): Promise<void>;
  dismissSshFingerprint(terminalId: string): void;
  dismissSshPassword(terminalId: string): void;
}

let clientInstance: DualChannelClient | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function ensureClient(set: (partial: Partial<MobileAppState> | ((s: MobileAppState) => Partial<MobileAppState>)) => void, get: () => MobileAppState): DualChannelClient {
  if (clientInstance) return clientInstance;
  clientInstance = new DualChannelClient({
    clientId: getOrCreateClientId(),
    clientName: typeof navigator !== "undefined" ? (navigator.userAgent.includes("Android") ? "Android 手机" : "Mobile Web") : "Mobile",
    onStatusChange: (connection) => {
      set({ connection });
    },
    onBootstrap: (bootstrap: RemoteBootstrap, meta) => {
      set((s) => ({
        demoMode: false,
        desktopName: meta.desktopName,
        desktopVersion: meta.version,
        sessions: bootstrap.sessions,
        activeDesktopSessionId: bootstrap.activeSessionId,
        models: bootstrap.models,
        permissions: bootstrap.permissions,
        questions: bootstrap.questions,
        automation: bootstrap.automation,
        workspaces: bootstrap.workspaces,
        selectedWorkspace: s.selectedWorkspace ?? bootstrap.workspaces[0]?.path,
        sshHosts: bootstrap.sshHosts
      }));
      const watchedId = get().currentSessionId;
      if (watchedId) {
        void clientInstance?.rpc("session.subscribe", { sessionId: watchedId }).then((res) => {
          if (res.snapshot) {
            set((s) => ({ snapshots: { ...s.snapshots, [res.snapshot!.sessionId]: res.snapshot! } }));
          }
        }).catch(() => {});
      }
    },
    onEvent: (event, data) => {
      switch (event) {
        case "sessions.updated": {
          const d = data as { sessions: RemoteSessionSummary[]; activeSessionId?: string };
          set({ sessions: d.sessions, activeDesktopSessionId: d.activeSessionId });
          break;
        }
        case "session.snapshot": {
          const d = data as { snapshot: RemoteSessionSnapshot };
          set((s) => ({ snapshots: { ...s.snapshots, [d.snapshot.sessionId]: d.snapshot } }));
          break;
        }
        case "session.patch": {
          const patch = data as Parameters<typeof applyRemoteSessionPatch>[1];
          const prev = get().snapshots[patch.sessionId];
          if (!prev) {
            void clientInstance?.rpc("session.subscribe", { sessionId: patch.sessionId }).then((res) => {
              if (res.snapshot) {
                set((s) => ({ snapshots: { ...s.snapshots, [res.snapshot!.sessionId]: res.snapshot! } }));
              }
            }).catch(() => {});
            break;
          }
          const next = applyRemoteSessionPatch(prev, patch);
          if (next) {
            set((s) => ({ snapshots: { ...s.snapshots, [patch.sessionId]: next } }));
          } else {
            void clientInstance?.rpc("session.subscribe", { sessionId: patch.sessionId }).then((res) => {
              if (res.snapshot) {
                set((s) => ({ snapshots: { ...s.snapshots, [res.snapshot!.sessionId]: res.snapshot! } }));
              }
            }).catch(() => {});
          }
          break;
        }
        case "permission.added": {
          const d = data as { request: RemotePermissionRequest };
          set((s) => ({
            permissions: [...s.permissions.filter((p) => p.id !== d.request.id), d.request]
          }));
          void hapticLight();
          void notifyPendingAction("需要权限审批", `${d.request.toolName}: ${d.request.summary}`);
          break;
        }
        case "permission.dismissed": {
          const d = data as { id: string };
          set((s) => ({ permissions: s.permissions.filter((p) => p.id !== d.id) }));
          break;
        }
        case "question.added": {
          const d = data as { request: RemoteQuestionRequest };
          set((s) => ({
            questions: [...s.questions.filter((q) => q.id !== d.request.id), d.request]
          }));
          void hapticLight();
          void notifyPendingAction("收到提问 / 计划审查", d.request.questions[0]?.text ?? "请确认处理");
          break;
        }
        case "question.dismissed": {
          const d = data as { id: string };
          set((s) => ({ questions: s.questions.filter((q) => q.id !== d.id) }));
          break;
        }
        case "automation.updated": {
          set({ automation: data as RemoteAutomationSnapshot });
          break;
        }
        case "terminal.event": {
          const ev = data as RemoteTerminalEvent;
          if (ev.type === "data") {
            set((s) => ({
              terminalBuffers: {
                ...s.terminalBuffers,
                [ev.terminalId]: ((s.terminalBuffers[ev.terminalId] ?? "") + ev.data).slice(-120_000)
              }
            }));
          } else if (ev.type === "exit") {
            set((s) => ({
              terminalBuffers: {
                ...s.terminalBuffers,
                [ev.terminalId]: `${s.terminalBuffers[ev.terminalId] ?? ""}\r\n[进程已退出: ${ev.exitCode ?? 0}]\r\n`
              }
            }));
          } else if (ev.type === "error") {
            get().showToast(ev.message);
          }
          break;
        }
        case "ssh.event": {
          const ev = data as RemoteSshEvent;
          if (ev.type === "data") {
            set((s) => ({
              sshBuffers: {
                ...s.sshBuffers,
                [ev.terminalId]: ((s.sshBuffers[ev.terminalId] ?? "") + ev.data).slice(-120_000)
              }
            }));
          } else if (ev.type === "status") {
            set((s) => ({
              sshStatuses: { ...s.sshStatuses, [ev.terminalId]: ev.status }
            }));
          } else if (ev.type === "fingerprint") {
            set((s) => ({
              sshFingerprints: {
                ...s.sshFingerprints,
                [ev.terminalId]: { terminalId: ev.terminalId, hostId: "", fingerprint: ev.fingerprint }
              }
            }));
          } else if (ev.type === "password-required") {
            set((s) => ({
              sshPasswordPrompts: { ...s.sshPasswordPrompts, [ev.terminalId]: ev }
            }));
          } else if (ev.type === "error") {
            get().showToast(ev.message);
          }
          break;
        }
        case "error": {
          const d = data as { message: string };
          get().showToast(d.message);
          break;
        }
        default:
          break;
      }
    }
  });
  return clientInstance;
}

const initialProfiles = loadJson<DesktopProfile[]>(PROFILES_KEY, []);
const initialTheme = loadJson<"dark" | "light">(THEME_KEY, "dark");

export const useAppStore = create<MobileAppState>((set, get) => ({
  theme: initialTheme,
  route: initialProfiles.length > 0 ? "sessions" : "pairing",
  profiles: initialProfiles,
  activeDeviceId: initialProfiles[0]?.deviceId,
  demoMode: false,
  connection: { phase: "disconnected", channel: undefined, e2ee: false },
  desktopName: initialProfiles[0]?.desktopName ?? "未连接桌面",
  desktopVersion: "",

  sessions: [],
  snapshots: {},
  models: [],
  permissions: [],
  questions: [],
  automation: { tasks: [], runs: [], queue: { active: [], queued: [] }, config: { maxConcurrent: 2, defaultTimeoutMinutes: 30 } },
  workspaces: [],
  sshHosts: [],
  terminalBuffers: {},
  sshBuffers: {},
  sshStatuses: {},
  sshFingerprints: {},
  sshPasswordPrompts: {},

  init() {
    const theme = get().theme;
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", theme);
    }
    void syncStatusBarTheme(theme);
    const profiles = get().profiles;
    if (profiles.length > 0 && profiles[0]) {
      void get().connectSavedProfile(profiles[0].deviceId);
    }
  },

  setTheme(theme) {
    saveJson(THEME_KEY, theme);
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", theme);
    }
    void syncStatusBarTheme(theme);
    set({ theme });
  },

  setRoute(route) {
    set({ route });
  },

  showToast(message) {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = setTimeout(() => {
      set({ toast: undefined });
    }, 2400);
  },

  async pairWithUri(uri) {
    const parsed = parsePairingUri(uri);
    const profile: DesktopProfile = {
      deviceId: parsed.deviceId,
      desktopName: parsed.desktopName || parsed.deviceId,
      token: parsed.token,
      ...(parsed.lanUrl ? { lanUrl: parsed.lanUrl } : {}),
      ...(parsed.relayUrl ? { relayUrl: parsed.relayUrl } : {}),
      ...(parsed.e2eeKey ? { e2eeKey: parsed.e2eeKey } : {})
    };
    await get().saveAndConnectProfile(profile);
  },

  async saveAndConnectProfile(profile) {
    // 同 deviceId 重新保存时保留旧 profile 的 e2eeKey：手动表单默认留空，
    // 若直接整体替换会把已配对的加密密钥静默删掉，之后只能发明文握手。
    const previous = get().profiles.find((p) => p.deviceId === profile.deviceId);
    const merged: DesktopProfile = {
      ...profile,
      ...(profile.e2eeKey || !previous?.e2eeKey ? {} : { e2eeKey: previous.e2eeKey })
    };
    const next = [merged, ...get().profiles.filter((p) => p.deviceId !== merged.deviceId)];
    saveJson(PROFILES_KEY, next);
    set({ profiles: next, activeDeviceId: merged.deviceId, demoMode: false, route: "sessions" });
    const client = ensureClient(set, get);
    await client.connect(merged);
    // connect() 失败时不抛错而是进入重连/停止重连，所以 toast 必须看真实状态，
    // 否则无论连没连上都弹「已连接」，用户以为成功实际一直在重连。
    const status = client.getStatus();
    if (status.phase === "connected") {
      get().showToast(`已连接 ${merged.desktopName}`);
    } else {
      get().showToast(status.error ? `连接失败：${status.error}` : `正在连接 ${merged.desktopName}…`);
    }
  },

  removeProfile(deviceId) {
    const next = get().profiles.filter((p) => p.deviceId !== deviceId);
    saveJson(PROFILES_KEY, next);
    if (get().activeDeviceId === deviceId) {
      clientInstance?.disconnect();
      set({ profiles: next, activeDeviceId: next[0]?.deviceId });
    } else {
      set({ profiles: next });
    }
  },

  async connectSavedProfile(deviceId) {
    const profile = get().profiles.find((p) => p.deviceId === deviceId);
    if (!profile) return;
    set({ activeDeviceId: deviceId, demoMode: false });
    const client = ensureClient(set, get);
    await client.connect(profile);
  },

  reconnect() {
    const id = get().activeDeviceId;
    if (id) void get().connectSavedProfile(id);
  },

  async handleAppResume() {
    if (get().demoMode) return;
    const id = get().activeDeviceId;
    if (!id) return;
    const client = clientInstance;
    const status = client?.getStatus();
    // 正在建连（如从系统相册/相机权限弹窗返回）时不打断当前握手
    if (status?.phase === "connecting") return;
    // 致命鉴权/配置错误已主动停连，切回前台不再盲目重连覆盖提示
    if (status?.phase === "disconnected" && status.errorCode) return;
    if (status?.phase === "connected" && client) {
      const alive = await client.probeHealth(3_000);
      if (alive) return;
      // probeHealth 超时已触发 handleDisconnect -> reconnecting；若未触发则立即补连
      if (client.getStatus().phase !== "connected") {
        await get().connectSavedProfile(id);
      }
      return;
    }
    await get().connectSavedProfile(id);
  },

  enterDemoMode() {
    set({
      demoMode: true,
      route: "sessions",
      desktopName: DEMO_BOOTSTRAP.desktopName,
      desktopVersion: DEMO_BOOTSTRAP.version,
      connection: { phase: "connected", channel: "lan", latencyMs: 8, e2ee: true },
      sessions: DEMO_BOOTSTRAP.sessions,
      activeDesktopSessionId: DEMO_BOOTSTRAP.activeSessionId,
      snapshots: { [DEMO_SESSION_SNAPSHOT.sessionId]: DEMO_SESSION_SNAPSHOT },
      currentSessionId: DEMO_SESSION_SNAPSHOT.sessionId,
      models: DEMO_BOOTSTRAP.models,
      permissions: DEMO_BOOTSTRAP.permissions,
      questions: DEMO_BOOTSTRAP.questions,
      automation: DEMO_BOOTSTRAP.automation,
      workspaces: DEMO_BOOTSTRAP.workspaces,
      selectedWorkspace: DEMO_BOOTSTRAP.workspaces[0]?.path,
      sshHosts: DEMO_BOOTSTRAP.sshHosts
    });
    get().showToast("已进入离线交互演示模式");
  },

  async openSession(sessionId) {
    const prevId = get().currentSessionId;
    set({ currentSessionId: sessionId, route: "chat" });
    if (get().demoMode) return;
    const client = ensureClient(set, get);
    if (prevId && prevId !== sessionId) {
      void client.rpc("session.unsubscribe", { sessionId: prevId }).catch(() => {});
    }
    const res = await client.rpc("session.subscribe", { sessionId });
    if (res.snapshot) {
      set((s) => ({ snapshots: { ...s.snapshots, [sessionId]: res.snapshot! } }));
    }
  },

  async createBackgroundSession(workspace) {
    if (get().demoMode) {
      const id = `demo-${Date.now()}`;
      set((s) => ({
        sessions: [
          { id, path: "", workspace: workspace ?? "D:\\Utools插件\\PiDesktop", agentId: "default", agentName: "Pi 主助手", title: "新后台话题", modifiedAt: Date.now(), messageCount: 0 },
          ...s.sessions
        ],
        snapshots: {
          ...s.snapshots,
          [id]: { revision: 1, sessionId: id, workspace, thinkingLevel: "medium", busy: false, status: "就绪", messages: [], executions: [], queuedMessages: [] }
        },
        currentSessionId: id,
        route: "chat"
      }));
      return;
    }
    const client = ensureClient(set, get);
    const { sessionId } = await client.rpc("session.new", { ...(workspace ? { workspace } : {}) });
    await get().openSession(sessionId);
    get().showToast("已在后台创建会话");
  },

  async sendPrompt(sessionId, text, attachments) {
    if (get().demoMode) {
      set((s) => {
        const snap = s.snapshots[sessionId];
        if (!snap) return {};
        return {
          snapshots: {
            ...s.snapshots,
            [sessionId]: {
              ...snap,
              messages: [
                ...snap.messages,
                { id: `u-${Date.now()}`, role: "user", timestamp: Date.now(), blocks: [{ type: "text", text }] },
                { id: `a-${Date.now() + 1}`, role: "assistant", timestamp: Date.now() + 1, blocks: [{ type: "text", text: "收到，已在演示会话中模拟响应。" }] }
              ]
            }
          }
        };
      });
      return;
    }
    await ensureClient(set, get).rpc("session.prompt", { sessionId, text, ...(attachments?.length ? { attachments } : {}) });
  },

  async queuePrompt(sessionId, text, attachments) {
    if (get().demoMode) {
      get().showToast("演示模式：已模拟排队指令");
      return;
    }
    await ensureClient(set, get).rpc("session.queue", { sessionId, text, ...(attachments?.length ? { attachments } : {}) });
    get().showToast("已加入执行队列");
  },

  async abortSession(sessionId) {
    if (get().demoMode) return;
    await ensureClient(set, get).rpc("session.abort", { sessionId });
  },

  async killExecution(sessionId, executionId) {
    if (get().demoMode) {
      set((s) => {
        const snap = s.snapshots[sessionId];
        if (!snap) return {};
        return {
          snapshots: {
            ...s.snapshots,
            [sessionId]: {
              ...snap,
              executions: snap.executions.map((e) => e.id === executionId ? { ...e, status: "aborted", killable: false } : e)
            }
          }
        };
      });
      return;
    }
    await ensureClient(set, get).rpc("session.killExecution", { sessionId, executionId });
    get().showToast("已发送停止命令");
  },

  async setSessionModel(sessionId, provider, id) {
    if (get().demoMode) {
      set((s) => {
        const snap = s.snapshots[sessionId];
        if (!snap) return {};
        return { snapshots: { ...s.snapshots, [sessionId]: { ...snap, model: { provider, id } } } };
      });
      return;
    }
    await ensureClient(set, get).rpc("session.setModel", { sessionId, provider, id });
  },

  async setSessionThinking(sessionId, level) {
    if (get().demoMode) {
      set((s) => {
        const snap = s.snapshots[sessionId];
        if (!snap) return {};
        return { snapshots: { ...s.snapshots, [sessionId]: { ...snap, thinkingLevel: level } } };
      });
      return;
    }
    await ensureClient(set, get).rpc("session.setThinking", { sessionId, level });
  },

  async resolvePermission(id, decision) {
    void hapticLight();
    if (get().demoMode) {
      set((s) => ({ permissions: s.permissions.filter((p) => p.id !== id) }));
      get().showToast(decision === "deny" ? "已拒绝" : "已放行");
      return;
    }
    await ensureClient(set, get).rpc("permission.resolve", { id, decision });
    set((s) => ({ permissions: s.permissions.filter((p) => p.id !== id) }));
  },

  async resolveQuestion(id, answers, model) {
    void hapticLight();
    if (get().demoMode) {
      set((s) => ({ questions: s.questions.filter((q) => q.id !== id) }));
      get().showToast("已提交回答");
      return;
    }
    await ensureClient(set, get).rpc("question.resolve", { id, ...(answers ? { answers } : {}), ...(model ? { model } : {}) });
    set((s) => ({ questions: s.questions.filter((q) => q.id !== id) }));
  },

  async toggleAutomation(id, enabled, agentId) {
    if (get().demoMode) {
      set((s) => ({
        automation: {
          ...s.automation,
          tasks: s.automation.tasks.map((t) => t.id === id ? { ...t, enabled } : t)
        }
      }));
      return;
    }
    await ensureClient(set, get).rpc("automation.toggle", { id, enabled, ...(agentId ? { agentId } : {}) });
  },

  async runAutomation(id, agentId) {
    if (get().demoMode) {
      get().showToast("演示模式：已触发后台执行");
      return;
    }
    await ensureClient(set, get).rpc("automation.run", { id, ...(agentId ? { agentId } : {}) });
    get().showToast("已触发运行");
  },

  async dispatchAutomation(name, prompt, workspace) {
    if (get().demoMode) {
      get().showToast(`演示模式：已派发「${name}」`);
      return;
    }
    await ensureClient(set, get).rpc("automation.dispatch", { name, prompt, workspace });
    get().showToast("已派发至后台工作台");
  },

  async reviewAutomationRun(runId, reviewState) {
    if (get().demoMode) {
      set((s) => ({
        automation: {
          ...s.automation,
          runs: s.automation.runs.map((r) => r.id === runId ? { ...r, reviewState } : r)
        }
      }));
      return;
    }
    await ensureClient(set, get).rpc("automation.run.review", { runId, reviewState });
  },

  async rejectAutomationRun(runId, feedback) {
    if (get().demoMode) {
      set((s) => ({
        automation: {
          ...s.automation,
          runs: s.automation.runs.map((r) => r.id === runId ? { ...r, reviewState: "reworked" } : r)
        }
      }));
      get().showToast("已打回续跑");
      return;
    }
    await ensureClient(set, get).rpc("automation.run.reject", { runId, feedback });
    get().showToast("已提交修改意见续跑");
  },

  async fetchRunTranscript(runId, sessionId) {
    if (get().demoMode) {
      return { messages: DEMO_SESSION_SNAPSHOT.messages };
    }
    return ensureClient(set, get).rpc("automation.run.transcript", {
      ...(runId ? { runId } : {}),
      ...(sessionId ? { sessionId } : {})
    });
  },

  async loadDirectory(workspace, relativePath) {
    if (get().demoMode) {
      set({
        selectedWorkspace: workspace,
        fileSearchResults: undefined,
        currentListing: {
          workspace,
          relativePath: relativePath ?? "",
          entries: [
            { name: "src", relativePath: "src", kind: "directory" },
            { name: "remote-bridge.ts", relativePath: "src/main/remote-bridge.ts", kind: "file" },
            { name: "README.md", relativePath: "README.md", kind: "file" }
          ]
        }
      });
      return;
    }
    const listing = await ensureClient(set, get).rpc("files.list", { workspace, ...(relativePath ? { relativePath } : {}) });
    set({ selectedWorkspace: workspace, currentListing: listing, fileSearchResults: undefined });
  },

  async searchFiles(workspace, query) {
    if (!query.trim()) {
      set({ fileSearchResults: undefined });
      return;
    }
    if (get().demoMode) {
      set({ fileSearchResults: [{ name: "remote-bridge.ts", relativePath: "src/main/remote-bridge.ts", kind: "file" }] });
      return;
    }
    const res = await ensureClient(set, get).rpc("files.search", { workspace, query });
    set({ fileSearchResults: res.entries });
  },

  async previewFile(workspace, relativePath) {
    if (get().demoMode) {
      set({
        filePreview: {
          workspace,
          relativePath,
          name: relativePath.split("/").pop() ?? relativePath,
          kind: "code",
          language: "typescript",
          size: 2048,
          content: "export class RemoteWatchCoordinator {\n  // 只读预览示例\n}\n"
        }
      });
      return;
    }
    const preview = await ensureClient(set, get).rpc("files.preview", { workspace, relativePath });
    set({ filePreview: preview });
  },

  citeFileToChat(relativePath) {
    set({ chatDraftCite: `@${relativePath} `, route: "chat" });
    get().showToast(`已引用 ${relativePath}`);
  },

  async createPty(terminalId, cols, rows, cwd) {
    if (get().demoMode) {
      set((s) => ({
        terminalBuffers: { ...s.terminalBuffers, [terminalId]: "PS D:\\Utools插件\\PiDesktop> # 演示 PTY 已就绪\r\n" }
      }));
      return;
    }
    await ensureClient(set, get).rpc("terminal.create", { terminalId, cols, rows, ...(cwd ? { cwd } : {}) });
  },

  async sendPtyInput(terminalId, data) {
    if (get().demoMode) {
      set((s) => ({
        terminalBuffers: { ...s.terminalBuffers, [terminalId]: (s.terminalBuffers[terminalId] ?? "") + data }
      }));
      return;
    }
    await ensureClient(set, get).rpc("terminal.input", { terminalId, data });
  },

  async resizePty(terminalId, cols, rows) {
    if (get().demoMode) return;
    await ensureClient(set, get).rpc("terminal.resize", { terminalId, cols, rows });
  },

  async killPty(terminalId) {
    if (get().demoMode) return;
    await ensureClient(set, get).rpc("terminal.kill", { terminalId });
  },

  async connectSsh(params) {
    if (get().demoMode) {
      set((s) => ({
        sshStatuses: { ...s.sshStatuses, [params.terminalId]: "connected" },
        sshBuffers: { ...s.sshBuffers, [params.terminalId]: `[SSH 演示连接 ${params.hostId}]\r\nroot@host:~# ` }
      }));
      return;
    }
    await ensureClient(set, get).rpc("ssh.connect", params);
  },

  async sendSshInput(terminalId, data) {
    if (get().demoMode) return;
    await ensureClient(set, get).rpc("ssh.input", { terminalId, data });
  },

  async resizeSsh(terminalId, cols, rows) {
    if (get().demoMode) return;
    await ensureClient(set, get).rpc("ssh.resize", { terminalId, cols, rows });
  },

  async killSsh(terminalId) {
    if (get().demoMode) return;
    await ensureClient(set, get).rpc("ssh.kill", { terminalId });
  },

  dismissSshFingerprint(terminalId) {
    set((s) => {
      const next = { ...s.sshFingerprints };
      delete next[terminalId];
      return { sshFingerprints: next };
    });
  },

  dismissSshPassword(terminalId) {
    set((s) => {
      const next = { ...s.sshPasswordPrompts };
      delete next[terminalId];
      return { sshPasswordPrompts: next };
    });
  }
}));
