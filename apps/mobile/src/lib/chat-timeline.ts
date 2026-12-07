import type { RemoteChatMessage, RemoteMessageBlock, RemoteToolExecution } from "@catmobile/protocol";

export interface GroupedChatMessage extends RemoteChatMessage {
  /** Timestamp of the last source message when multiple consecutive assistant messages were merged. */
  endedTimestamp?: number;
}

export type ToolCallBlock = Extract<RemoteMessageBlock, { type: "tool-call" }>;

export type ActionTimelineSegment =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool-call"; call: ToolCallBlock };

export interface ActionTimelineStats {
  thinkingCount: number;
  toolCount: number;
  failedCount: number;
  active: boolean;
  startedAt?: number;
  completedAt?: number;
}

function toSourceGroups(messages: RemoteChatMessage[]): RemoteChatMessage[][] {
  const groups: RemoteChatMessage[][] = [];
  for (const message of messages) {
    const previous = groups.at(-1);
    if (message.role === "assistant" && previous && previous[0]?.role === "assistant") {
      previous.push(message);
    } else {
      groups.push([message]);
    }
  }
  return groups;
}

function mergeSourceGroup(sources: RemoteChatMessage[]): GroupedChatMessage {
  const first = sources[0]!;
  const grouped: GroupedChatMessage = {
    ...first,
    blocks: [...first.blocks]
  };
  let maxTimestamp = first.timestamp;
  for (const message of sources.slice(1)) {
    grouped.blocks = [...grouped.blocks, ...message.blocks];
    grouped.streaming = Boolean(grouped.streaming || message.streaming);
    grouped.error = message.error ?? grouped.error;
    grouped.aborted = message.aborted ?? grouped.aborted;
    if (message.timestamp > maxTimestamp) {
      maxTimestamp = message.timestamp;
    }
  }
  if (sources.length > 1 && maxTimestamp > first.timestamp) {
    grouped.endedTimestamp = maxTimestamp;
  }
  return grouped;
}

/**
 * Merge consecutive assistant messages (interleaved with tool calls) into a single visual turn,
 * matching PiDesktop's `groupAssistantMessages`.
 */
export function groupAssistantMessages(messages: RemoteChatMessage[]): GroupedChatMessage[] {
  return toSourceGroups(messages).map((sources) => mergeSourceGroup(sources));
}

export interface AssistantMessageGrouper {
  (messages: RemoteChatMessage[]): GroupedChatMessage[];
}

/**
 * Identity-preserving grouper so unchanged historical turns keep stable object references
 * during streaming or composer re-renders.
 */
export function createAssistantMessageGrouper(): AssistantMessageGrouper {
  let cache: Array<{ sources: RemoteChatMessage[]; grouped: GroupedChatMessage }> = [];
  return (messages) => {
    const sourceGroups = toSourceGroups(messages);
    const nextCache: Array<{ sources: RemoteChatMessage[]; grouped: GroupedChatMessage }> = [];
    const result: GroupedChatMessage[] = [];
    for (let index = 0; index < sourceGroups.length; index += 1) {
      const sources = sourceGroups[index]!;
      const cached = cache[index];
      if (
        cached &&
        cached.sources.length === sources.length &&
        cached.sources.every((message, position) => message === sources[position])
      ) {
        nextCache.push(cached);
        result.push(cached.grouped);
        continue;
      }
      const grouped = mergeSourceGroup(sources);
      nextCache.push({ sources, grouped });
      result.push(grouped);
    }
    cache = nextCache;
    return result;
  };
}

export const EMPTY_EXECUTIONS: RemoteToolExecution[] = [];

export interface MessageExecutionSubsetter {
  (messages: readonly RemoteChatMessage[], executions: readonly RemoteToolExecution[]): RemoteToolExecution[][];
}

interface SubsetCacheEntry {
  message: RemoteChatMessage;
  callIds: string[];
  subset: RemoteToolExecution[];
}

/**
 * Derive per-message execution subsets matched by `tool-call` block IDs, preserving array
 * identity for historical messages when only the active message's execution updates.
 */
export function createMessageExecutionSubsetter(): MessageExecutionSubsetter {
  let cache: SubsetCacheEntry[] = [];
  return (messages, executions) => {
    const byId = new Map(executions.map((execution) => [execution.id, execution]));
    const orderById = new Map(executions.map((execution, index) => [execution.id, index]));
    const nextCache: SubsetCacheEntry[] = [];
    const result: RemoteToolExecution[][] = [];

    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]!;
      const callIds = message.blocks
        .filter((block): block is ToolCallBlock => block.type === "tool-call")
        .map((block) => block.id);

      if (callIds.length === 0) {
        nextCache.push({ message, callIds, subset: EMPTY_EXECUTIONS });
        result.push(EMPTY_EXECUTIONS);
        continue;
      }

      const uniqueHits: RemoteToolExecution[] = [];
      const seen = new Set<string>();
      for (const id of callIds) {
        if (seen.has(id)) continue;
        seen.add(id);
        const exec = byId.get(id);
        if (exec) uniqueHits.push(exec);
      }
      uniqueHits.sort((a, b) => (orderById.get(a.id) ?? 0) - (orderById.get(b.id) ?? 0));

      const cached = cache[index];
      const sameCalls =
        cached !== undefined &&
        cached.message === message &&
        cached.callIds.length === callIds.length &&
        cached.callIds.every((id, pos) => id === callIds[pos]);
      const sameSubset =
        sameCalls &&
        cached.subset.length === uniqueHits.length &&
        cached.subset.every((exec, pos) => exec === uniqueHits[pos]);

      const subset = sameSubset ? cached.subset : uniqueHits.length === 0 ? EMPTY_EXECUTIONS : uniqueHits;
      nextCache.push({ message, callIds, subset });
      result.push(subset);
    }

    cache = nextCache;
    return result;
  };
}

/**
 * Build chronological timeline segments (`thinking` / `tool-call` / `text`) preserving exact
 * execution order and coalescing adjacent text blocks, matching PiDesktop's `actionTimelineSegments`.
 */
export function actionTimelineSegments(message: RemoteChatMessage, showThinking = true): ActionTimelineSegment[] {
  if (message.role !== "assistant") return [];
  const segments: ActionTimelineSegment[] = [];
  for (const block of message.blocks) {
    if (block.type === "thinking") {
      if (showThinking && block.text) segments.push({ type: "thinking", text: block.text });
      continue;
    }
    if (block.type === "tool-call") {
      segments.push({ type: "tool-call", call: block });
      continue;
    }
    if (block.type !== "text" || !block.text) continue;
    const previous = segments.at(-1);
    if (previous?.type === "text") previous.text += block.text;
    else segments.push({ type: "text", text: block.text });
  }
  return segments;
}

/**
 * Split timeline segments at the last thinking/tool-call node: everything up to and including it
 * belongs to the collapsible `process`, while any text after it is the visible `trailing` final reply.
 */
export function splitActionTimeline(segments: readonly ActionTimelineSegment[]): {
  process: ActionTimelineSegment[];
  trailing: Array<Extract<ActionTimelineSegment, { type: "text" }>>;
} {
  const lastActionIndex = segments.reduce(
    (index, segment, currentIndex) => (segment.type === "thinking" || segment.type === "tool-call" ? currentIndex : index),
    -1
  );
  if (lastActionIndex < 0) {
    return {
      process: [],
      trailing: segments.filter((segment): segment is Extract<ActionTimelineSegment, { type: "text" }> => segment.type === "text")
    };
  }
  return {
    process: segments.slice(0, lastActionIndex + 1),
    trailing: segments
      .slice(lastActionIndex + 1)
      .filter((segment): segment is Extract<ActionTimelineSegment, { type: "text" }> => segment.type === "text")
  };
}

export function actionTimelineStats(
  process: readonly ActionTimelineSegment[],
  executions: readonly RemoteToolExecution[],
  processActive = false
): ActionTimelineStats {
  const calls = process.filter(
    (segment): segment is Extract<ActionTimelineSegment, { type: "tool-call" }> => segment.type === "tool-call"
  );
  const executionById = new Map(executions.map((execution) => [execution.id, execution]));
  const running = calls.some(({ call }) => executionById.get(call.id)?.status === "running");
  const matched = calls
    .map(({ call }) => executionById.get(call.id))
    .filter((execution): execution is RemoteToolExecution => execution !== undefined);
  const starts = matched
    .map((execution) => execution.startedAt)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const ends = matched
    .map((execution) => execution.endedAt)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));

  return {
    thinkingCount: process.filter((segment) => segment.type === "thinking").length,
    toolCount: calls.length,
    failedCount: matched.filter((execution) => execution.status === "error").length,
    active: processActive || running,
    startedAt: starts.length ? Math.min(...starts) : undefined,
    completedAt: matched.length > 0 && ends.length === matched.length ? Math.max(...ends) : undefined
  };
}

export function formatProcessDuration(startedAt: number, completedAt: number): string {
  const duration = Math.max(0, completedAt - startedAt);
  if (duration < 1000) return `${duration} 毫秒`;
  const seconds = Math.round(duration / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) return remainder ? `${minutes} 分 ${remainder} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  const minuteRemainder = minutes % 60;
  return minuteRemainder ? `${hours} 小时 ${minuteRemainder} 分` : `${hours} 小时`;
}

export function formatToolDuration(startedAt?: number, endedAt?: number): string | undefined {
  if (typeof startedAt !== "number" || typeof endedAt !== "number") return undefined;
  const duration = Math.max(0, endedAt - startedAt);
  if (duration < 1000) return `${duration}ms`;
  const seconds = duration / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${(seconds / 60).toFixed(1)}m`;
}

const TOOL_LABELS: Record<string, string> = {
  read: "读取文件",
  bash: "执行命令",
  powershell: "执行 PowerShell",
  edit: "编辑文件",
  edit_file: "编辑文件",
  write: "写入文件",
  grep: "搜索内容",
  find: "查找文件",
  ls: "列出目录",
  ask_question: "向用户提问",
  delegate_agent: "委派子代理",
  todo_write: "更新任务清单",
  memory_write: "写入长期记忆",
  memory_read: "读取长期记忆",
  memory_list: "列出长期记忆",
  memory_search: "检索长期记忆",
  memory_delete: "删除长期记忆",
  recognize_images: "识别图片",
  browser_navigate: "浏览器导航",
  browser_snapshot: "浏览器页面快照",
  browser_click: "浏览器点击",
  browser_type: "浏览器输入",
  browser_press: "浏览器按键",
  browser_scroll: "浏览器滚动",
  browser_eval: "浏览器执行脚本",
  browser_screenshot: "浏览器截图",
  browser_wait: "浏览器等待",
  browser_get: "浏览器读取信息",
  browser_select: "浏览器下拉选择",
  browser_upload: "浏览器上传文件",
  browser_save_image: "浏览器保存图片",
  browser_screenshot_full: "浏览器整页截图",
  browser_tabs: "浏览器标签页",
  browser_jev_run: "Jev 快速浏览器执行",
  ssh_hosts: "SSH 主机列表",
  ssh_connect: "SSH 连接主机",
  ssh_exec: "SSH 执行命令",
  ssh_write: "SSH 写入输入",
  ssh_read: "SSH 读取输出",
  ssh_close: "SSH 断开连接",
  ssh_upload: "SSH 上传文件",
  ssh_download: "SSH 下载文件",
  ssh_batch: "SSH 批量执行",
  ssh_manage: "SSH 主机与指纹管理",
  computer_windows: "枚举桌面窗口",
  computer_inspect: "探测窗口控件",
  computer_screenshot: "窗口截图",
  computer_click: "桌面点击",
  computer_type: "桌面输入文本",
  computer_press: "桌面按键",
  computer_mouse: "桌面滚轮/悬停/拖拽",
  gallery_publish: "发布作品",
  automation_create: "创建定时任务"
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

function compactSummaryPath(path: string): string {
  const normalized = path.trim().replaceAll("\\", "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : normalized;
}

function truncateInlineSummary(value: string, maxChars: number): string {
  const firstLine = value.trim().split(/\r?\n/u)[0]?.replace(/\s+/gu, " ").trim() ?? "";
  if (!firstLine) return "";
  return firstLine.length > maxChars ? `${firstLine.slice(0, maxChars - 1)}…` : firstLine;
}

/**
 * Extract a concise single-line target summary (command / path / query / URL) from tool arguments,
 * matching PiDesktop's `toolCallTargetSummary`.
 */
export function toolCallTargetSummary(name: string, args: unknown, fallbackSummary?: string): string | undefined {
  if (args && typeof args === "object") {
    const record = args as Record<string, unknown>;
    const str = (key: string): string | undefined => {
      const val = record[key];
      return typeof val === "string" && val.trim() ? val.trim() : undefined;
    };

    if (name === "delegate_agent") {
      const goal = str("goal");
      return goal ? truncateInlineSummary(goal, 60) : fallbackSummary;
    }
    if (name === "read") {
      const p = str("path") ?? str("file_path");
      if (p) {
        const offset = typeof record.offset === "number" && Number.isFinite(record.offset) ? `:${record.offset}` : "";
        return `${compactSummaryPath(p)}${offset}`;
      }
    }
    if (name === "edit" || name === "edit_file") {
      const p = str("path") ?? str("file_path");
      if (p) {
        const editsCount = Array.isArray(record.edits) ? record.edits.length : 1;
        const suffix = editsCount > 1 ? ` (${editsCount} 处)` : "";
        return `${compactSummaryPath(p)}${suffix}`;
      }
    }
    if (name === "write") {
      const p = str("path") ?? str("file_path");
      if (p) return compactSummaryPath(p);
    }
    if (name === "bash" || name === "powershell") {
      const cmd = str("command") ?? str("cmd");
      if (cmd) return truncateInlineSummary(cmd, 68);
    }
    if (name === "grep") {
      const pattern = str("pattern") ?? str("query");
      const p = str("path");
      if (pattern) {
        const q = truncateInlineSummary(pattern, 38);
        return p ? `"${q}" · ${compactSummaryPath(p)}` : `"${q}"`;
      }
      if (p) return compactSummaryPath(p);
    }
    if (name === "find" || name === "ls") {
      const target = str("pattern") ?? str("path") ?? str("dir");
      if (target) return compactSummaryPath(target);
    }
    if (name === "browser_navigate") {
      const url = str("url");
      if (url) return truncateInlineSummary(url, 64);
    }
    if (name === "browser_click" || name === "browser_type" || name === "browser_select" || name === "browser_wait") {
      const target = str("selector") ?? str("ref") ?? str("text") ?? str("url");
      if (target) return truncateInlineSummary(target, 56);
    }
    if (name === "ssh_exec" || name === "ssh_connect" || name === "ssh_upload" || name === "ssh_download") {
      const host = str("host") ?? str("hostId");
      const detail = str("command") ?? str("remotePath") ?? str("localPath");
      if (host && detail) return `${host} · ${truncateInlineSummary(detail, 48)}`;
      if (host || detail) return host ?? truncateInlineSummary(detail!, 56);
    }
    if (name === "memory_search" || name === "memory_save" || name === "memory_get" || name === "memory_forget") {
      const target = str("query") ?? str("title") ?? str("id");
      if (target) return truncateInlineSummary(target, 56);
    }
    if (name === "automation_create") {
      const title = str("name");
      if (title) return truncateInlineSummary(title, 56);
    }

    for (const key of ["path", "file", "filePath", "file_path", "url", "query", "command", "name", "title", "target", "id"]) {
      const val = str(key);
      if (val) return key.includes("path") || key === "file" ? compactSummaryPath(val) : truncateInlineSummary(val, 60);
    }
  }
  return fallbackSummary ? truncateInlineSummary(fallbackSummary, 68) : undefined;
}

export function formatToolArgs(name: string, args: unknown): string {
  if (args === undefined || args === null) return "（无参数）";
  if (typeof args === "object") {
    const record = args as Record<string, unknown>;
    if ((name === "edit" || name === "edit_file") && typeof record.path === "string") {
      const count = Array.isArray(record.edits) ? record.edits.length : 1;
      return `path: ${record.path}\nedits: ${count} 处`;
    }
    if (name === "write" && typeof record.content === "string") {
      const path = typeof record.path === "string" ? record.path : typeof record.file_path === "string" ? record.file_path : undefined;
      const lines = path ? [`path: ${path}`] : [];
      lines.push(`content: ${record.content.length} 字符`);
      return lines.join("\n");
    }
    if (name === "delegate_agent" && typeof record.goal === "string") {
      const lines = [`goal: ${truncateInlineSummary(record.goal, 80)}`];
      if (typeof record.role === "string" && record.role) lines.push(`role: ${record.role}`);
      if (typeof record.subagent === "string" && record.subagent.trim()) lines.push(`subagent: ${record.subagent.trim()}`);
      if (typeof record.modelId === "string" && record.modelId) lines.push(`modelId: ${record.modelId}`);
      return lines.join("\n");
    }
  }
  try {
    const text = JSON.stringify(args, null, 2);
    return text === undefined ? String(args) : text;
  } catch {
    return String(args);
  }
}

export function toolCallStatusLabel(execution: RemoteToolExecution | undefined, processActive: boolean): string {
  if (execution?.status === "aborted") return "已中止";
  if (execution?.status === "error") return "失败";
  if (execution?.status === "done") return "已运行";
  if (execution?.status === "running") return "运行中";
  return processActive ? "运行中" : "已运行";
}
