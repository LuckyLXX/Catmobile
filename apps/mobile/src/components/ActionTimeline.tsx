import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RemoteToolExecution } from "@catmobile/protocol";
import {
  actionTimelineSegments,
  actionTimelineStats,
  formatProcessDuration,
  formatToolArgs,
  formatToolDuration,
  splitActionTimeline,
  toolCallStatusLabel,
  toolCallTargetSummary,
  toolLabel,
  type ActionTimelineSegment,
  type GroupedChatMessage,
  type ToolCallBlock
} from "../lib/chat-timeline";
import { Icon } from "./Icon";
import { RichMessageContent } from "./RichMessageContent";

const MAX_TOOL_OUTPUT_CHARS = 20_000;
const THINKING_MEASURE_INTERVAL_MS = 200;

function truncateToolOutput(output: string): string {
  return output.length > MAX_TOOL_OUTPUT_CHARS
    ? `${output.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（输出过长，已截断显示）`
    : output;
}

function useElapsedNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function actionTimelineNodeState(
  segment: ActionTimelineSegment,
  execution: RemoteToolExecution | undefined,
  processActive: boolean
): string {
  if (segment.type === "thinking") return "thinking";
  if (segment.type === "text") return "text";
  if (execution?.status === "done") return "completed";
  return execution?.status ?? (processActive ? "running" : "completed");
}

function ActionTimelineNodeIcon({
  segment,
  execution,
  processActive
}: {
  segment: ActionTimelineSegment;
  execution: RemoteToolExecution | undefined;
  processActive: boolean;
}) {
  if (segment.type === "thinking") return <Icon name="brain" size={13} />;
  if (segment.type === "text") return <Icon name="chat" size={13} />;
  if (execution?.status === "running" || (!execution && processActive)) {
    return <Icon name="loader" size={13} className="spinning" />;
  }
  if (execution?.status === "aborted") return <Icon name="stop-circle" size={13} />;
  if (execution?.status === "error") return <Icon name="alert" size={13} />;
  return <Icon name="check" size={13} />;
}

const ThinkingBlock = memo(function ThinkingBlock({ text, label }: { text: string; label: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const bodyRef = useRef<HTMLParagraphElement | null>(null);
  const lastMeasuredAtRef = useRef(0);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || expanded) return;
    const measure = () => {
      const node = bodyRef.current;
      if (!node) return;
      lastMeasuredAtRef.current = Date.now();
      setOverflowing(node.scrollHeight > node.clientHeight + 1);
    };
    const sinceLast = Date.now() - lastMeasuredAtRef.current;
    if (sinceLast >= THINKING_MEASURE_INTERVAL_MS) {
      measure();
      return;
    }
    const timer = window.setTimeout(measure, THINKING_MEASURE_INTERVAL_MS - sinceLast);
    return () => window.clearTimeout(timer);
  }, [text, expanded]);

  return (
    <>
      <strong>{label}</strong>
      <p ref={bodyRef} className={`action-thinking-body${expanded ? " expanded" : ""}`}>
        {text}
      </p>
      {overflowing ? (
        <button
          type="button"
          className="action-thinking-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起" : "展开全文"}
        </button>
      ) : null}
    </>
  );
});

function PatchDiffView({ patch }: { patch: string }) {
  const lines = patch.split(/\r?\n/u);
  return (
    <pre className="action-timeline-call-code diff-view">
      {lines.map((line, index) => {
        const cls =
          line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")
            ? "diff-hunk"
            : line.startsWith("+")
              ? "diff-add"
              : line.startsWith("-")
                ? "diff-remove"
                : "diff-context";
        return (
          <span key={index} className={cls}>
            {line || " "}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

const ToolCallDetails = memo(function ToolCallDetails({
  call,
  execution,
  processActive,
  onKillExecution
}: {
  call: ToolCallBlock;
  execution: RemoteToolExecution | undefined;
  processActive: boolean;
  onKillExecution?: (executionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const running = execution?.status === "running" || (!execution && processActive);
  const targetSummary = useMemo(
    () => toolCallTargetSummary(call.name, call.arguments, execution?.summary),
    [call.name, call.arguments, execution?.summary]
  );
  const statusText = toolCallStatusLabel(execution, processActive);
  const durationText = formatToolDuration(execution?.startedAt, execution?.endedAt);
  const formattedArgs = useMemo(() => (open ? formatToolArgs(call.name, call.arguments) : ""), [open, call.name, call.arguments]);

  return (
    <details className="action-timeline-call" open={open}>
      <summary
        className="action-timeline-call-summary"
        onClick={(e) => {
          e.preventDefault();
          setOpen((v) => !v);
        }}
      >
        <span className="action-timeline-call-main">
          <strong>{toolLabel(call.name)}</strong>
          {targetSummary ? (
            <code className="action-timeline-call-target" title={targetSummary}>
              {targetSummary}
            </code>
          ) : null}
        </span>
        {execution?.status === "running" && execution.killable && onKillExecution ? (
          <button
            type="button"
            className="btn-kill-mini"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onKillExecution(execution.id);
            }}
          >
            停止命令
          </button>
        ) : null}
        <span className="action-timeline-call-status">
          {statusText}
          {durationText ? ` · ${durationText}` : ""}
        </span>
        <Icon name="chevron" size={12} className="action-timeline-call-chevron" />
      </summary>

      {open ? (
        <div className="action-timeline-call-detail">
          {execution?.changedFiles?.length ? (
            <div className="action-timeline-call-section">
              <span className="action-timeline-call-section-title">改动文件</span>
              <div className="session-meta">
                {execution.changedFiles.map((file) => (
                  <span key={file} className="meta-tag mono">
                    {file}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {execution?.patch ? (
            <div className="action-timeline-call-section">
              <span className="action-timeline-call-section-title">变更</span>
              <PatchDiffView patch={execution.patch} />
            </div>
          ) : null}

          <div className="action-timeline-call-section">
            <span className="action-timeline-call-section-title">调用指令</span>
            <pre className="action-timeline-call-code">{formattedArgs}</pre>
          </div>

          <div className="action-timeline-call-section">
            <span className="action-timeline-call-section-title">输出</span>
            {execution?.output ? (
              <pre className="action-timeline-call-code">{truncateToolOutput(execution.output)}</pre>
            ) : (
              <span className="action-timeline-call-empty">{running ? "运行中…" : "（无输出）"}</span>
            )}
          </div>
        </div>
      ) : null}
    </details>
  );
});

export interface ActionTimelineProps {
  message: GroupedChatMessage;
  executions: readonly RemoteToolExecution[];
  turnActive?: boolean;
  showThinking?: boolean;
  thinkingLabel?: string;
  onHtmlAction?: (text: string) => void;
  onKillExecution?: (executionId: string) => void;
}

export const ActionTimeline = memo(function ActionTimeline({
  message,
  executions,
  turnActive = false,
  showThinking = true,
  thinkingLabel = "思考过程",
  onHtmlAction,
  onKillExecution
}: ActionTimelineProps) {
  const segments = useMemo(() => actionTimelineSegments(message, showThinking), [message, showThinking]);
  const { process, trailing } = useMemo(() => splitActionTimeline(segments), [segments]);
  const processActive = turnActive || Boolean(message.streaming);
  const stats = useMemo(
    () => actionTimelineStats(process, executions, processActive),
    [process, executions, processActive]
  );

  const now = useElapsedNow(stats.active);

  // Active turns start expanded so progress is visible in real time; finished turns fold
  // automatically so the final reply is immediately readable. Manual toggles persist across re-renders.
  const [open, setOpen] = useState(stats.active);
  const prevActiveRef = useRef(stats.active);
  useEffect(() => {
    if (prevActiveRef.current !== stats.active) {
      prevActiveRef.current = stats.active;
      setOpen(stats.active);
    }
  }, [stats.active]);

  const executionById = useMemo(
    () => new Map(executions.map((execution) => [execution.id, execution])),
    [executions]
  );

  if (process.length === 0) {
    if (trailing.length === 0) return null;
    return (
      <>
        {trailing.map((segment, index) => (
          <RichMessageContent
            key={`trailing-${index}`}
            content={segment.text}
            streaming={message.streaming}
            messageKey={`${message.id}-trailing-${index}`}
            onHtmlAction={onHtmlAction}
          />
        ))}
      </>
    );
  }

  const historicalStartedAt =
    stats.startedAt === undefined ? message.timestamp : Math.min(message.timestamp, stats.startedAt);
  const endedCandidates = [stats.completedAt, message.endedTimestamp].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v) && v >= historicalStartedAt
  );
  const completedAt = stats.active ? now : endedCandidates.length > 0 ? Math.max(...endedCandidates) : undefined;
  const elapsed = completedAt !== undefined ? formatProcessDuration(historicalStartedAt, completedAt) : undefined;
  const summaryTitle = stats.active ? "正在处理" : elapsed ? `已处理 ${elapsed}` : "已处理";

  return (
    <>
      <details className={`action-timeline${stats.active ? " active" : ""}`} data-part="timeline" open={open}>
        <summary
          className="action-timeline-summary"
          onClick={(e) => {
            e.preventDefault();
            setOpen((v) => !v);
          }}
        >
          <span className="action-timeline-summary-main">
            <span className="action-timeline-summary-title">
              {stats.active ? (
                <span className="dot dot-accent dot-pulse" aria-hidden="true" />
              ) : (
                <Icon name="workflow" size={14} />
              )}
              <strong>{summaryTitle}</strong>
            </span>
            <span className="action-timeline-summary-meta">
              {stats.thinkingCount > 0 ? (
                <span className="action-timeline-pill">{stats.thinkingCount} 段思考</span>
              ) : null}
              {stats.toolCount > 0 ? (
                <span className="action-timeline-pill">{stats.toolCount} 次工具调用</span>
              ) : null}
              {stats.failedCount > 0 ? (
                <span className="action-timeline-pill is-error">{stats.failedCount} 个失败</span>
              ) : null}
            </span>
          </span>
          <Icon name="chevron" size={14} className="action-timeline-chevron" />
        </summary>

        {open ? (
          <div className="action-timeline-body">
            {process.map((segment, index) => {
              const execution = segment.type === "tool-call" ? executionById.get(segment.call.id) : undefined;
              const stateClass = actionTimelineNodeState(segment, execution, processActive);
              const key = segment.type === "tool-call" ? segment.call.id : `${segment.type}-${index}`;
              return (
                <div
                  key={key}
                  className={`action-timeline-node ${segment.type} ${stateClass}`}
                  data-node-kind={segment.type}
                  data-node-state={stateClass || undefined}
                >
                  <span className="action-timeline-node-icon">
                    <ActionTimelineNodeIcon segment={segment} execution={execution} processActive={processActive} />
                  </span>
                  <div className="action-timeline-node-content">
                    {segment.type === "thinking" ? (
                      <ThinkingBlock text={segment.text} label={thinkingLabel} />
                    ) : segment.type === "tool-call" ? (
                      <ToolCallDetails
                        call={segment.call}
                        execution={execution}
                        processActive={processActive}
                        onKillExecution={onKillExecution}
                      />
                    ) : (
                      <RichMessageContent
                        content={segment.text}
                        streaming={false}
                        messageKey={`${message.id}-process-${index}`}
                        onHtmlAction={onHtmlAction}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </details>

      {trailing.map((segment, index) => (
        <RichMessageContent
          key={`trailing-${index}`}
          content={segment.text}
          streaming={message.streaming}
          messageKey={`${message.id}-trailing-${index}`}
          onHtmlAction={onHtmlAction}
        />
      ))}
    </>
  );
});
