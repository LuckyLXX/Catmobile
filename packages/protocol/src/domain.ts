export type RemoteThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type RemoteAccessMode = "read-only" | "ask" | "workspace" | "full";
export type RemoteSessionRunStatus = "running" | "completed" | "failed" | "aborted";

export interface RemoteModelOption {
  provider: string;
  id: string;
  name: string;
  reasoning?: boolean;
  imageInput?: boolean;
}

export interface RemoteSessionSummary {
  id: string;
  path: string;
  workspace: string;
  agentId: string;
  agentName?: string;
  title: string;
  modifiedAt: number;
  messageCount: number;
  pinned?: boolean;
  archived?: boolean;
  runStatus?: RemoteSessionRunStatus;
  completedAt?: number;
  completedOutcome?: "completed" | "failed" | "aborted";
  preview?: string;
  isAutomation?: boolean;
  pendingApprovals?: number;
}

export type RemoteMessageBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool-call"; id: string; name: string; arguments: unknown }
  | { type: "image"; mimeType: string; data: string };

export interface RemoteChatMessage {
  id: string;
  uuid?: string;
  role: "user" | "assistant" | "extension";
  timestamp: number;
  blocks: RemoteMessageBlock[];
  attachments?: Array<{ kind: "image" | "file"; name: string; relativePath?: string }>;
  streaming?: boolean;
  error?: string;
  aborted?: boolean;
}

export interface RemoteToolExecution {
  id: string;
  name: string;
  status: "running" | "done" | "error" | "aborted";
  summary?: string;
  output?: string;
  patch?: string;
  startedAt?: number;
  endedAt?: number;
  killable?: boolean;
  changedFiles?: string[];
}

export interface RemoteQueuedMessage {
  kind: "steering" | "followUp";
  index: number;
  text: string;
  imageCount?: number;
}

export interface RemoteSessionSnapshot {
  revision: number;
  sessionId: string;
  sessionFile?: string;
  workspace?: string;
  agentId?: string;
  agentName?: string;
  readOnlyReason?: string;
  model?: { provider: string; id: string };
  thinkingLevel: RemoteThinkingLevel;
  busy: boolean;
  status: string;
  planMode?: boolean;
  messages: RemoteChatMessage[];
  executions: RemoteToolExecution[];
  queuedMessages: RemoteQueuedMessage[];
}

export interface RemoteChatMessagesPatch {
  reset?: RemoteChatMessage[];
  append?: RemoteChatMessage[];
  truncateTo?: number;
  replaceFrom?: number;
  items?: RemoteChatMessage[];
}

export interface RemoteToolExecutionsPatch {
  reset?: RemoteToolExecution[];
  upsert?: RemoteToolExecution[];
  remove?: string[];
}

export interface RemoteSessionPatch {
  sessionId: string;
  baseRevision?: number;
  revision: number;
  snapshot: Partial<Omit<RemoteSessionSnapshot, "messages" | "executions" | "sessionId" | "revision">>;
  messages?: RemoteChatMessagesPatch;
  executions?: RemoteToolExecutionsPatch;
}

export interface RemoteImageAttachment {
  kind: "image";
  name: string;
  mimeType: string;
  size: number;
  data: string;
}

export interface RemotePermissionRequest {
  id: string;
  sessionId?: string;
  toolName: string;
  summary: string;
  args: unknown;
  risk: "write" | "command" | "outside-workspace" | "browse" | "desktop" | "ssh";
  createdAt?: number;
}

export type RemotePermissionDecision = "allow-once" | "allow-session" | "deny";

export interface RemoteQuestionItem {
  text: string;
  type: "text" | "single" | "multiple";
  options: string[];
  detail?: string;
  handoffOption?: string;
  feedbackOption?: string;
}

export interface RemoteQuestionRequest {
  id: string;
  sessionId: string;
  toolCallId: string;
  questions: RemoteQuestionItem[];
}

export interface RemoteAutomationTask {
  id: string;
  name: string;
  kind?: "schedule" | "dispatch";
  scheduleText: string;
  prompt: string;
  agentId: string;
  workspace?: string;
  enabled: boolean;
  completedAt?: number;
  lastRun?: {
    sessionId: string;
    startedAt: number;
    status: "ok" | "error" | "aborted" | "delivered";
    preview?: string;
    error?: string;
  };
}

export interface RemoteAutomationRunRecord {
  id: string;
  taskId: string;
  taskName: string;
  agentId: string;
  agentName: string;
  sessionId?: string;
  startedAt: number;
  durationMs: number;
  status: "ok" | "error" | "aborted" | "skipped" | "delivered";
  trigger: "cron" | "manual" | "dispatch";
  workspace?: string;
  reviewState?: "pending" | "approved" | "reworked";
  completionPolicy?: "review" | "briefing" | "silent";
  changedFileCount?: number;
  preview?: string;
  error?: string;
}

export interface RemoteAutomationQueueState {
  active: Array<{
    taskId: string;
    taskName: string;
    agentName: string;
    sessionId: string;
    workspace?: string;
    startedAt: number;
  }>;
  queued: Array<{
    taskId: string;
    taskName: string;
    agentName: string;
    workspace?: string;
    queuedAt: number;
  }>;
}

export interface RemoteAutomationConfig {
  maxConcurrent: number;
  defaultTimeoutMinutes: number;
}

export interface RemoteAutomationSnapshot {
  tasks: RemoteAutomationTask[];
  runs: RemoteAutomationRunRecord[];
  queue: RemoteAutomationQueueState;
  config: RemoteAutomationConfig;
}

export interface RemoteWorkspaceInfo {
  path: string;
  name: string;
  missing?: boolean;
}

export interface RemoteDirectoryEntry {
  name: string;
  relativePath: string;
  kind: "file" | "directory";
}

export interface RemoteDirectoryListing {
  workspace: string;
  relativePath: string;
  entries: RemoteDirectoryEntry[];
}

export interface RemoteFileSearchEntry {
  name: string;
  relativePath: string;
  kind: "file" | "directory";
}

export interface RemoteFilePreview {
  workspace: string;
  relativePath: string;
  name: string;
  kind: "markdown" | "code" | "html" | "svg" | "image" | "text" | "binary" | "pdf";
  size: number;
  language?: string;
  mimeType?: string;
  content?: string;
  data?: string;
  truncated?: boolean;
}

export type RemoteTerminalEvent =
  | { type: "data"; terminalId: string; data: string }
  | { type: "exit"; terminalId: string; exitCode?: number }
  | { type: "error"; terminalId: string; message: string };

export interface RemoteSshHostSummary {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  groupId?: string;
  hasPassword: boolean;
  connected?: boolean;
}

export interface RemoteSshGroupSummary {
  id: string;
  name: string;
}

export type RemoteSshEvent =
  | { type: "data"; terminalId: string; data: string }
  | { type: "status"; terminalId: string; status: "connecting" | "connected" | "closed"; detail?: string }
  | { type: "error"; terminalId: string; message: string }
  | { type: "fingerprint"; terminalId: string; fingerprint: string }
  | {
      type: "password-required";
      terminalId: string;
      hostId: string;
      hostName: string;
      host: string;
      port: number;
      username: string;
      reason: "missing" | "auth-failed";
      detail?: string;
    };

export interface RemoteSessionSearchHit {
  sessionId: string;
  path: string;
  title: string;
  workspace: string;
  agentId: string;
  modifiedAt: number;
  timestamp: number;
  role: "user" | "assistant";
  snippet: string;
}

export interface RemoteBootstrap {
  desktopName: string;
  platform: string;
  version: string;
  activeSessionId?: string;
  sessions: RemoteSessionSummary[];
  models: RemoteModelOption[];
  permissions: RemotePermissionRequest[];
  questions: RemoteQuestionRequest[];
  automation: RemoteAutomationSnapshot;
  workspaces: RemoteWorkspaceInfo[];
  sshHosts: RemoteSshHostSummary[];
  sshGroups: RemoteSshGroupSummary[];
  connectedSshHostIds: string[];
}
