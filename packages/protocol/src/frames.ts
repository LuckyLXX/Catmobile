import type {
  RemoteAutomationRunRecord,
  RemoteAutomationSnapshot,
  RemoteBootstrap,
  RemoteChatMessage,
  RemoteDirectoryListing,
  RemoteFilePreview,
  RemoteFileSearchEntry,
  RemoteImageAttachment,
  RemotePermissionDecision,
  RemotePermissionRequest,
  RemoteQuestionRequest,
  RemoteSessionPatch,
  RemoteSessionSearchHit,
  RemoteSessionSnapshot,
  RemoteSessionSummary,
  RemoteSshEvent,
  RemoteSshGroupSummary,
  RemoteSshHostSummary,
  RemoteTerminalEvent,
  RemoteThinkingLevel,
  RemoteWorkspaceInfo
} from "./domain.js";

export const REMOTE_PROTOCOL_VERSION = 1 as const;

export interface EncryptedEnvelope {
  v: 1;
  enc: "aes-256-gcm";
  iv: string;
  ct: string;
}

export type RelayFrame =
  | { type: "relay.register"; deviceId: string; desktopSecret: string; desktopName?: string; accessKey?: string }
  | { type: "relay.registered"; deviceId: string }
  | { type: "relay.connect"; deviceId: string; clientId: string }
  | { type: "relay.ready"; deviceId: string; peerId: string }
  | { type: "relay.peer-joined"; peerId: string }
  | { type: "relay.peer-left"; peerId: string }
  | { type: "relay.forward"; peerId?: string; payload: string }
  | { type: "relay.kick"; peerId: string }
  | { type: "relay.error"; code: string; message: string };

export interface RemoteRpcSchema {
  "sessions.list": {
    params: Record<string, never> | undefined;
    result: { sessions: RemoteSessionSummary[]; activeSessionId?: string };
  };
  "session.open": {
    params: { path: string; workspace?: string; agentId?: string };
    result: { ok: true };
  };
  "session.new": {
    params: { workspace?: string; agentId?: string };
    result: { sessionId: string };
  };
  "session.subscribe": {
    params: { sessionId: string };
    result: { snapshot?: RemoteSessionSnapshot };
  };
  "session.unsubscribe": {
    params: { sessionId: string };
    result: { ok: true };
  };
  "session.prompt": {
    params: { sessionId: string; text: string; attachments?: RemoteImageAttachment[] };
    result: { ok: true };
  };
  "session.queue": {
    params: { sessionId: string; text: string; attachments?: RemoteImageAttachment[] };
    result: { ok: true };
  };
  "session.abort": {
    params: { sessionId: string };
    result: { ok: true };
  };
  "session.killExecution": {
    params: { sessionId: string; executionId: string };
    result: { ok: true };
  };
  "session.setModel": {
    params: { sessionId: string; provider: string; id: string };
    result: { ok: true };
  };
  "session.setThinking": {
    params: { sessionId: string; level: RemoteThinkingLevel };
    result: { ok: true };
  };
  "session.search": {
    params: { query: string; showAutomation?: boolean };
    result: { hits: RemoteSessionSearchHit[]; scanned: number; total: number };
  };
  "permission.resolve": {
    params: { id: string; decision: RemotePermissionDecision };
    result: { ok: true };
  };
  "question.resolve": {
    params: { id: string; answers?: string[]; model?: { provider: string; id: string } };
    result: { ok: true };
  };
  "automation.list": {
    params: Record<string, never> | undefined;
    result: RemoteAutomationSnapshot;
  };
  "automation.toggle": {
    params: { id: string; enabled: boolean; agentId?: string };
    result: { ok: true };
  };
  "automation.run": {
    params: { id: string; agentId?: string };
    result: { ok: true };
  };
  "automation.dispatch": {
    params: { name: string; prompt: string; workspace: string; agentId?: string };
    result: { ok: true };
  };
  "automation.stop": {
    params: { id: string; agentId?: string };
    result: { ok: true };
  };
  "automation.run.review": {
    params: { runId: string; reviewState: "approved" | "pending" };
    result: { ok: true };
  };
  "automation.run.reject": {
    params: { runId: string; feedback: string };
    result: { ok: true };
  };
  "automation.run.transcript": {
    params: { runId?: string; sessionId?: string; agentId?: string };
    result: { messages: RemoteChatMessage[]; live?: boolean };
  };
  "files.workspaces": {
    params: Record<string, never> | undefined;
    result: { workspaces: RemoteWorkspaceInfo[] };
  };
  "files.list": {
    params: { workspace: string; relativePath?: string };
    result: RemoteDirectoryListing;
  };
  "files.search": {
    params: { workspace: string; query: string };
    result: { entries: RemoteFileSearchEntry[] };
  };
  "files.preview": {
    params: { workspace: string; relativePath: string };
    result: RemoteFilePreview;
  };
  "terminal.create": {
    params: { terminalId: string; cwd?: string; cols: number; rows: number; shell?: string };
    result: { terminalId: string };
  };
  "terminal.input": {
    params: { terminalId: string; data: string };
    result: { ok: true };
  };
  "terminal.resize": {
    params: { terminalId: string; cols: number; rows: number };
    result: { ok: true };
  };
  "terminal.kill": {
    params: { terminalId: string };
    result: { ok: true };
  };
  "ssh.hosts": {
    params: Record<string, never> | undefined;
    result: { hosts: RemoteSshHostSummary[]; groups: RemoteSshGroupSummary[]; connectedHostIds: string[] };
  };
  "ssh.connect": {
    params: {
      terminalId: string;
      hostId: string;
      cols: number;
      rows: number;
      trustFingerprint?: boolean;
      password?: string;
      rememberPassword?: boolean;
    };
    result: { ok: true };
  };
  "ssh.input": {
    params: { terminalId: string; data: string };
    result: { ok: true };
  };
  "ssh.resize": {
    params: { terminalId: string; cols: number; rows: number };
    result: { ok: true };
  };
  "ssh.kill": {
    params: { terminalId: string };
    result: { ok: true };
  };
}

export type RemoteRpcMethod = keyof RemoteRpcSchema;

export interface RemoteEventSchema {
  "sessions.updated": { sessions: RemoteSessionSummary[]; activeSessionId?: string };
  "session.snapshot": { snapshot: RemoteSessionSnapshot };
  "session.patch": RemoteSessionPatch;
  "permission.added": { request: RemotePermissionRequest };
  "permission.dismissed": { id: string };
  "question.added": { request: RemoteQuestionRequest };
  "question.dismissed": { id: string };
  "automation.updated": RemoteAutomationSnapshot;
  "automation.runEvent": {
    id: string;
    status: "ok" | "error" | "aborted" | "delivered" | "running";
    taskName?: string;
    runId?: string;
    message?: string;
    run?: RemoteAutomationRunRecord;
  };
  "terminal.event": RemoteTerminalEvent;
  "ssh.event": RemoteSshEvent;
  "toast": { level: "info" | "warn" | "error"; message: string };
  "error": { message: string };
}

export type RemoteEventName = keyof RemoteEventSchema;

export type ClientAppFrame =
  | {
      type: "auth.hello";
      v: 1;
      deviceId: string;
      token: string;
      clientId: string;
      clientName: string;
    }
  | { type: "ping"; ts: number }
  | {
      [M in RemoteRpcMethod]: {
        type: "rpc.req";
        reqId: string;
        method: M;
        params: RemoteRpcSchema[M]["params"];
      };
    }[RemoteRpcMethod];

export type ServerAppFrame =
  | {
      type: "auth.ok";
      v: 1;
      desktopName: string;
      version: string;
      e2ee: boolean;
      bootstrap: RemoteBootstrap;
    }
  | { type: "auth.error"; code: string; message: string }
  | { type: "pong"; ts: number }
  | { type: "rpc.res"; reqId: string; ok: true; result: unknown }
  | { type: "rpc.res"; reqId: string; ok: false; error: string }
  | {
      [E in RemoteEventName]: {
        type: "event";
        event: E;
        data: RemoteEventSchema[E];
      };
    }[RemoteEventName];
