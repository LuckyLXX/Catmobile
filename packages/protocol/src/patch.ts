import type {
  RemoteChatMessage,
  RemoteChatMessagesPatch,
  RemoteSessionPatch,
  RemoteSessionSnapshot,
  RemoteToolExecution,
  RemoteToolExecutionsPatch
} from "./domain.js";

export function applyRemoteMessagesPatch(
  previous: readonly RemoteChatMessage[],
  patch: RemoteChatMessagesPatch
): RemoteChatMessage[] | undefined {
  if (patch.reset) return patch.reset;
  if (patch.append) {
    return patch.append.length === 0 ? [...previous] : [...previous, ...patch.append];
  }
  if (patch.truncateTo !== undefined) {
    if (patch.truncateTo < 0 || patch.truncateTo > previous.length) return undefined;
    return patch.truncateTo === previous.length ? [...previous] : previous.slice(0, patch.truncateTo);
  }
  if (patch.replaceFrom !== undefined) {
    if (patch.replaceFrom < 0 || patch.replaceFrom > previous.length) return undefined;
    return [...previous.slice(0, patch.replaceFrom), ...(patch.items ?? [])];
  }
  return [...previous];
}

export function applyRemoteExecutionsPatch(
  previous: readonly RemoteToolExecution[],
  patch: RemoteToolExecutionsPatch
): RemoteToolExecution[] | undefined {
  if (patch.reset) return patch.reset;
  const next = [...previous];
  const indexById = new Map<string, number>();
  for (let i = 0; i < next.length; i += 1) {
    const item = next[i];
    if (item) indexById.set(item.id, i);
  }
  for (const item of patch.upsert ?? []) {
    const idx = indexById.get(item.id);
    if (idx === undefined) {
      indexById.set(item.id, next.length);
      next.push(item);
    } else {
      next[idx] = item;
    }
  }
  if (patch.remove && patch.remove.length > 0) {
    const removed = new Set(patch.remove);
    return next.filter((item) => !removed.has(item.id));
  }
  return next;
}

export function applyRemoteSessionPatch(
  previous: RemoteSessionSnapshot,
  patch: RemoteSessionPatch
): RemoteSessionSnapshot | undefined {
  if (previous.sessionId !== patch.sessionId) return undefined;
  if (patch.baseRevision !== undefined && previous.revision !== patch.baseRevision) return undefined;
  const messages = patch.messages
    ? applyRemoteMessagesPatch(previous.messages, patch.messages)
    : previous.messages;
  if (!messages) return undefined;
  const executions = patch.executions
    ? applyRemoteExecutionsPatch(previous.executions, patch.executions)
    : previous.executions;
  if (!executions) return undefined;
  return {
    ...previous,
    ...patch.snapshot,
    sessionId: previous.sessionId,
    revision: patch.revision,
    messages,
    executions
  };
}
