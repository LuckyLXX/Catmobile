import { useMemo, useState } from "react";
import type { RemoteChatMessage } from "@catmobile/protocol";
import { ActionTimeline } from "../../components/ActionTimeline";
import { Icon } from "../../components/Icon";
import { RichMessageContent } from "../../components/RichMessageContent";
import { EMPTY_EXECUTIONS, groupAssistantMessages } from "../../lib/chat-timeline";
import { useAppStore } from "../../store/app-store";

export function AutomationScreen() {
  const automation = useAppStore((s) => s.automation);
  const workspaces = useAppStore((s) => s.workspaces);
  const toggleAutomation = useAppStore((s) => s.toggleAutomation);
  const runAutomation = useAppStore((s) => s.runAutomation);
  const dispatchAutomation = useAppStore((s) => s.dispatchAutomation);
  const reviewAutomationRun = useAppStore((s) => s.reviewAutomationRun);
  const rejectAutomationRun = useAppStore((s) => s.rejectAutomationRun);
  const fetchRunTranscript = useAppStore((s) => s.fetchRunTranscript);
  const showToast = useAppStore((s) => s.showToast);

  const [tab, setTab] = useState<"review" | "history" | "cron">("review");
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [dispatchName, setDispatchName] = useState("");
  const [dispatchPrompt, setDispatchPrompt] = useState("");
  const [dispatchWs, setDispatchWs] = useState(workspaces[0]?.path ?? "");
  const [rejectingRunId, setRejectingRunId] = useState<string>();
  const [rejectFeedback, setRejectFeedback] = useState("");
  const [transcriptMessages, setTranscriptMessages] = useState<RemoteChatMessage[]>();

  const pendingRuns = useMemo(
    () =>
      automation.runs.filter(
        (r) => r.reviewState === "pending" || (!r.reviewState && r.status === "ok" && r.completionPolicy !== "silent")
      ),
    [automation.runs]
  );
  const cronTasks = useMemo(
    () => automation.tasks.filter((t) => t.kind !== "dispatch"),
    [automation.tasks]
  );

  async function handleDispatch() {
    if (!dispatchName.trim() || !dispatchPrompt.trim()) {
      showToast("请填写任务名称和指令");
      return;
    }
    try {
      await dispatchAutomation(dispatchName.trim(), dispatchPrompt.trim(), dispatchWs || workspaces[0]?.path || "");
      setDispatchOpen(false);
      setDispatchName("");
      setDispatchPrompt("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleOpenTranscript(runId: string, sessionId?: string) {
    try {
      const res = await fetchRunTranscript(runId, sessionId);
      setTranscriptMessages(res.messages);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  const displayedRuns = tab === "review" ? pendingRuns : automation.runs.slice(0, 30);

  return (
    <>
      <header className="app-header">
        <div className="app-title-group">
          <div style={{ minWidth: 0 }}>
            <div className="app-h1">自动化工作台</div>
            <div className="app-sub">后台派单 · 交付验收</div>
          </div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setDispatchOpen(true)}>
          <Icon name="plus" size={14} />
          快速派单
        </button>
      </header>

      <div className="screen-toolbar">
        <div className="metrics-bar">
          <div className="metric-cell">
            <span className="metric-val tabular" style={{ color: "var(--emerald)" }}>{automation.queue.active.length}</span>
            <span className="metric-lbl">运行中</span>
          </div>
          <div className="metric-cell">
            <span className="metric-val tabular" style={{ color: "var(--amber)" }}>{pendingRuns.length}</span>
            <span className="metric-lbl">待验收</span>
          </div>
          <div className="metric-cell">
            <span className="metric-val tabular">{cronTasks.length}</span>
            <span className="metric-lbl">定时规则</span>
          </div>
        </div>

        <div className="seg" style={{ width: "100%" }}>
          <button type="button" className={`seg-btn ${tab === "review" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => setTab("review")}>
            待验收 ({pendingRuns.length})
          </button>
          <button type="button" className={`seg-btn ${tab === "history" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => setTab("history")}>
            全部记录 ({automation.runs.length})
          </button>
          <button type="button" className={`seg-btn ${tab === "cron" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => setTab("cron")}>
            定时规则 ({cronTasks.length})
          </button>
        </div>
      </div>

      <div className="screen-body">
        {tab !== "cron" ? (
          displayedRuns.length === 0 ? (
            <div className="card" style={{ textAlign: "center", padding: 24, color: "var(--muted)", fontSize: 13 }}>
              {tab === "review" ? "暂无待验收交付" : "暂无自动化运行记录"}
            </div>
          ) : (
            displayedRuns.map((r) => (
              <section key={r.id} className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span className="truncate" style={{ fontSize: 13.5, fontWeight: 650 }}>{r.taskName}</span>
                  {r.reviewState === "approved" ? (
                    <span className="tag tag-emerald">已通过</span>
                  ) : r.reviewState === "reworked" ? (
                    <span className="tag tag-accent">已打回</span>
                  ) : (
                    <span className="tag tag-amber">待验收</span>
                  )}
                </div>
                <div className="session-meta">
                  <span className="meta-tag">{r.agentName}</span>
                  <span className="meta-tag tabular">{Math.round(r.durationMs / 1000)}s</span>
                  {r.changedFileCount ? <span className="meta-tag">{r.changedFileCount} 个文件改动</span> : null}
                </div>
                {r.preview || r.error ? <div className="session-preview">{r.error ?? r.preview}</div> : null}

                {rejectingRunId === r.id ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <textarea
                      rows={2}
                      className="field-textarea"
                      placeholder="输入修改意见续跑…"
                      value={rejectFeedback}
                      onChange={(e) => setRejectFeedback(e.target.value)}
                    />
                    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                      <button type="button" className="btn btn-sm" onClick={() => setRejectingRunId(undefined)}>取消</button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          void rejectAutomationRun(r.id, rejectFeedback.trim() || "请按要求重新修改");
                          setRejectingRunId(undefined);
                          setRejectFeedback("");
                        }}
                      >
                        发送续跑
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="btn btn-sm" style={{ flex: 1 }} onClick={() => void handleOpenTranscript(r.id, r.sessionId)}>
                      查看记录
                    </button>
                    {r.reviewState !== "approved" ? (
                      <>
                        <button type="button" className="btn btn-sm" style={{ flex: 1 }} onClick={() => setRejectingRunId(r.id)}>
                          打回续跑
                        </button>
                        <button type="button" className="btn btn-emerald btn-sm" style={{ flex: 1.1 }} onClick={() => void reviewAutomationRun(r.id, "approved")}>
                          验收通过
                        </button>
                      </>
                    ) : null}
                  </div>
                )}
              </section>
            ))
          )
        ) : cronTasks.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: 24, color: "var(--muted)", fontSize: 13 }}>
            暂无定时自动化规则
          </div>
        ) : (
          cronTasks.map((t) => (
            <section key={t.id} className="card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="truncate" style={{ fontSize: 13.5, fontWeight: 600 }}>{t.name}</div>
                <div className="mono truncate" style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>
                  {t.scheduleText}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => void runAutomation(t.id, t.agentId)}>运行</button>
              <button
                type="button"
                className={`switch ${t.enabled ? "on" : ""}`}
                onClick={() => void toggleAutomation(t.id, !t.enabled, t.agentId)}
                aria-label="开关定时规则"
              >
                <span className="switch-knob" />
              </button>
            </section>
          ))
        )}
      </div>

      {dispatchOpen ? (
        <div className="sheet-backdrop" onClick={() => setDispatchOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div style={{ fontSize: 14, fontWeight: 650 }}>快速派发后台任务</div>
            <input type="text" className="field-input" placeholder="任务名称" value={dispatchName} onChange={(e) => setDispatchName(e.target.value)} />
            <textarea rows={3} className="field-textarea" placeholder="任务要求…" value={dispatchPrompt} onChange={(e) => setDispatchPrompt(e.target.value)} />
            <select className="field-select" value={dispatchWs || workspaces[0]?.path || ""} onChange={(e) => setDispatchWs(e.target.value)}>
              {workspaces.map((w) => (
                <option key={w.path} value={w.path}>{w.name} ({w.path})</option>
              ))}
            </select>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className="btn" onClick={() => setDispatchOpen(false)}>取消</button>
              <button type="button" className="btn btn-primary" onClick={() => void handleDispatch()}>立即派发</button>
            </div>
          </div>
        </div>
      ) : null}

      {transcriptMessages ? (
        <div className="sheet-backdrop" onClick={() => setTranscriptMessages(undefined)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexShrink: 0 }}>
              <span style={{ fontSize: 14, fontWeight: 650 }}>运行只读记录</span>
              <button type="button" className="btn btn-sm" onClick={() => setTranscriptMessages(undefined)}>关闭</button>
            </div>
            <div className="sheet-scroll">
              {groupAssistantMessages(transcriptMessages).map((m) => {
                if (m.role === "assistant") {
                  return (
                    <div key={m.id} className="card" style={{ padding: 10 }}>
                      <div className="mono" style={{ fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>{m.role}</div>
                      <ActionTimeline message={m} executions={EMPTY_EXECUTIONS} />
                    </div>
                  );
                }
                const text = m.blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
                return (
                  <div key={m.id} className="card" style={{ padding: 10 }}>
                    <div className="mono" style={{ fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>{m.role}</div>
                    <RichMessageContent content={text} messageKey={`transcript-${m.id}`} />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
