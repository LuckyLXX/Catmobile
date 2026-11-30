import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RemoteImageAttachment, RemoteThinkingLevel } from "@catmobile/protocol";
import { Icon } from "../../components/Icon";
import { RichMessageContent } from "../../components/RichMessageContent";
import { useAppStore } from "../../store/app-store";
import { compressImageFile } from "../../transport/image-compress";

const THINKING_LEVELS: RemoteThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function ChatScreen() {
  const currentSessionId = useAppStore((s) => s.currentSessionId);
  const snapshots = useAppStore((s) => s.snapshots);
  const sessions = useAppStore((s) => s.sessions);
  const models = useAppStore((s) => s.models);
  const permissions = useAppStore((s) => s.permissions);
  const chatDraftCite = useAppStore((s) => s.chatDraftCite);
  const setRoute = useAppStore((s) => s.setRoute);
  const sendPrompt = useAppStore((s) => s.sendPrompt);
  const queuePrompt = useAppStore((s) => s.queuePrompt);
  const abortSession = useAppStore((s) => s.abortSession);
  const killExecution = useAppStore((s) => s.killExecution);
  const setSessionModel = useAppStore((s) => s.setSessionModel);
  const setSessionThinking = useAppStore((s) => s.setSessionThinking);
  const resolvePermission = useAppStore((s) => s.resolvePermission);
  const showToast = useAppStore((s) => s.showToast);

  const snapshot = currentSessionId ? snapshots[currentSessionId] : undefined;
  const summary = sessions.find((s) => s.id === currentSessionId);

  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<RemoteImageAttachment[]>([]);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const streamRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (chatDraftCite) {
      setInput((prev) => prev + chatDraftCite);
      useAppStore.setState({ chatDraftCite: undefined });
    }
  }, [chatDraftCite]);

  // Auto-resize composer textarea cleanly between 36px and 104px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 32), 104)}px`;
  }, [input]);

  // Reset scroll tracking when switching sessions
  useEffect(() => {
    stickBottomRef.current = true;
    setShowScrollBottom(false);
  }, [currentSessionId]);

  useEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    if (stickBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [snapshot?.messages.length, snapshot?.executions.length, snapshot?.revision]);

  function handleStreamScroll() {
    const el = streamRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distance <= 56;
    stickBottomRef.current = atBottom;
    setShowScrollBottom(!atBottom);
  }

  function scrollToBottom() {
    const el = streamRef.current;
    if (!el) return;
    stickBottomRef.current = true;
    setShowScrollBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }

  const handleHtmlAction = useCallback((actionText: string) => {
    setInput((prev) => {
      if (!prev.trim()) return actionText;
      return /\s$/u.test(prev) ? `${prev}${actionText}` : `${prev}\n${actionText}`;
    });
    textareaRef.current?.focus();
    showToast("已填入输入框，点击发送");
  }, [showToast]);

  const sortedFilteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    const list = models.filter((m) => {
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q)
      );
    });
    const curProvider = snapshot?.model?.provider;
    const curId = snapshot?.model?.id;
    return [...list].sort((a, b) => {
      const aSelected = a.provider === curProvider && a.id === curId ? 0 : 1;
      const bSelected = b.provider === curProvider && b.id === curId ? 0 : 1;
      return aSelected - bSelected;
    });
  }, [models, modelQuery, snapshot?.model?.provider, snapshot?.model?.id]);

  if (!currentSessionId) {
    return (
      <div className="screen-body" style={{ justifyContent: "center", alignItems: "center" }}>
        <button type="button" className="btn" onClick={() => setRoute("sessions")}>返回会话列表</button>
      </div>
    );
  }

  const sessionPendingPerms = permissions.filter((p) => !p.sessionId || p.sessionId === currentSessionId);
  const currentPerm = sessionPendingPerms[0];
  const canSend = input.trim().length > 0 || attachments.length > 0;

  async function handleSend() {
    const text = input.trim();
    if (!text && attachments.length === 0) return;
    setInput("");
    const imgs = [...attachments];
    setAttachments([]);
    stickBottomRef.current = true;
    setShowScrollBottom(false);
    try {
      if (snapshot?.busy) {
        await queuePrompt(currentSessionId!, text, imgs);
      } else {
        await sendPrompt(currentSessionId!, text, imgs);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handlePickImages(files: FileList | null) {
    if (!files || files.length === 0) return;
    try {
      const next: RemoteImageAttachment[] = [];
      for (const file of Array.from(files).slice(0, 4)) {
        next.push(await compressImageFile(file));
      }
      setAttachments((prev) => [...prev, ...next]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  const modelLabel = snapshot?.model?.id ?? "未选模型";
  const thinkingLabel = snapshot?.thinkingLevel ?? "medium";

  return (
    <>
      <header className="app-header">
        <button type="button" className="icon-btn" onClick={() => setRoute("sessions")} title="返回会话">
          <Icon name="back" size={16} />
        </button>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="app-h1 truncate">{summary?.title ?? "会话观察"}</div>
          <div className="app-sub truncate">{snapshot?.status || "后台观察（不抢桌面焦点）"}</div>
        </div>
        <button
          type="button"
          className="model-pill"
          onClick={() => {
            setModelQuery("");
            setModelSheetOpen(true);
          }}
        >
          <span className="truncate">{modelLabel}</span>
          <span className="model-pill-think">{thinkingLabel}</span>
          <Icon name="chevron" size={12} style={{ flexShrink: 0 }} />
        </button>
        <button type="button" className="icon-btn" onClick={() => setRoute("files")} title="工作区只读文件">
          <Icon name="folder" size={15} />
        </button>
      </header>

      <div className="chat-stream-wrap">
        <div className="chat-stream" ref={streamRef} onScroll={handleStreamScroll}>
          {!snapshot ? (
            <div className="card" style={{ textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
              正在同步会话快照…
            </div>
          ) : snapshot.messages.length === 0 ? (
            <div className="card" style={{ textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
              会话已就绪，输入指令即可开始执行
            </div>
          ) : (
            snapshot.messages.map((msg) => {
              const imageBlocks = msg.blocks.filter(
                (b): b is Extract<typeof b, { type: "image" }> => b.type === "image"
              );

              if (msg.role === "user") {
                const text = msg.blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
                return (
                  <div key={msg.id} className="user-bubble-wrap">
                    <div className="user-bubble">
                      {msg.attachments?.map((att, idx) => (
                        <div key={idx} className="attach-chip">
                          <Icon name="image" size={12} />
                          <span>{att.name}</span>
                        </div>
                      ))}
                      {text ? <div>{text}</div> : null}
                      {imageBlocks.map((img, idx) => (
                        <img
                          key={idx}
                          src={`data:${img.mimeType};base64,${img.data}`}
                          alt="附件图片"
                          style={{ maxWidth: "100%", borderRadius: 10, display: "block", marginTop: 6 }}
                        />
                      ))}
                    </div>
                  </div>
                );
              }

              const thinkingBlocks = msg.blocks.filter(
                (b): b is Extract<typeof b, { type: "thinking" }> => b.type === "thinking"
              );
              const textBlocks = msg.blocks.filter(
                (b): b is Extract<typeof b, { type: "text" }> => b.type === "text"
              );
              const textContent = textBlocks.map((b) => b.text).join("\n\n");

              return (
                <div key={msg.id} className="assistant-turn">
                  {thinkingBlocks.length > 0 ? (
                    <div className="thinking-card">
                      <button
                        type="button"
                        className="thinking-head"
                        onClick={() => setExpandedThinking((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))}
                      >
                        <span>思考过程</span>
                        <Icon name="chevron" size={13} />
                      </button>
                      {expandedThinking[msg.id] ? (
                        <div className="thinking-body">{thinkingBlocks.map((t) => t.text).join("\n")}</div>
                      ) : null}
                    </div>
                  ) : null}

                  {textContent ? (
                    <RichMessageContent
                      content={textContent}
                      streaming={msg.streaming}
                      messageKey={msg.id}
                      onHtmlAction={handleHtmlAction}
                    />
                  ) : null}

                  {msg.streaming ? <span className="caret" /> : null}

                  {imageBlocks.map((img, idx) => (
                    <img
                      key={idx}
                      src={`data:${img.mimeType};base64,${img.data}`}
                      alt="回复图片"
                      style={{ maxWidth: "100%", borderRadius: 10, display: "block" }}
                    />
                  ))}

                  {msg.error ? <div className="tag tag-rose">{msg.error}</div> : null}
                  {msg.aborted ? <div className="meta-tag">已停止生成</div> : null}
                </div>
              );
            })
          )}

          {snapshot?.executions.slice(-8).map((exec) => {
            const expanded = Boolean(expandedTools[exec.id]);
            const hasDetails = Boolean(exec.summary || exec.output || exec.patch || exec.changedFiles?.length);
            return (
              <div key={exec.id} className="tool-card">
                <button
                  type="button"
                  className="tool-row"
                  onClick={() => {
                    if (!hasDetails) return;
                    setExpandedTools((prev) => ({ ...prev, [exec.id]: !prev[exec.id] }));
                  }}
                >
                  <div className="tool-left">
                    {exec.status === "running" ? (
                      <span className="dot dot-emerald dot-pulse" />
                    ) : exec.status === "done" ? (
                      <span style={{ color: "var(--emerald)", display: "inline-flex" }}><Icon name="check" size={13} /></span>
                    ) : (
                      <span style={{ color: "var(--rose)", display: "inline-flex" }}><Icon name="stop" size={12} /></span>
                    )}
                    <span className="tool-name">{exec.name}</span>
                    {exec.summary ? <span className="tool-arg truncate">{exec.summary}</span> : null}
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {exec.status === "running" && exec.killable ? (
                      <span
                        role="button"
                        tabIndex={0}
                        className="btn-kill-mini"
                        onClick={(e) => {
                          e.stopPropagation();
                          void killExecution(currentSessionId, exec.id);
                        }}
                      >
                        停止命令
                      </span>
                    ) : null}
                    {hasDetails ? (
                      <Icon
                        name="chevron"
                        size={13}
                        style={{
                          color: "var(--muted)",
                          transform: expanded ? "rotate(180deg)" : undefined,
                          transition: "transform 0.16s ease"
                        }}
                      />
                    ) : null}
                  </div>
                </button>

                {expanded && hasDetails ? (
                  <div className="tool-card-body">
                    {exec.summary ? (
                      <div style={{ fontSize: 12, color: "var(--muted)", wordBreak: "break-word" }}>{exec.summary}</div>
                    ) : null}
                    {exec.changedFiles?.length ? (
                      <div className="session-meta">
                        {exec.changedFiles.map((f) => (
                          <span key={f} className="meta-tag mono">{f}</span>
                        ))}
                      </div>
                    ) : null}
                    {exec.output || exec.patch ? (
                      <div className="cmd-box tool-output">{exec.output || exec.patch}</div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {showScrollBottom ? (
          <button type="button" className="scroll-bottom-btn" onClick={scrollToBottom}>
            <Icon name="chevron" size={13} />
            回到底部
          </button>
        ) : null}
      </div>

      {currentPerm ? (
        <div className="inline-approval-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <Icon name="shield" size={14} style={{ color: "var(--amber)", flexShrink: 0 }} />
            <span className="truncate">需要批准：{currentPerm.toolName} · {currentPerm.summary}</span>
          </div>
          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            <button type="button" className="btn btn-sm" onClick={() => setRoute("approvals")}>详情</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void resolvePermission(currentPerm.id, "allow-once")}>放行</button>
          </div>
        </div>
      ) : null}

      {attachments.length > 0 ? (
        <div style={{ display: "flex", gap: 6, padding: "0 14px 6px", flexWrap: "wrap" }}>
          {attachments.map((att, idx) => (
            <button
              key={idx}
              type="button"
              className="attach-chip"
              onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
            >
              <Icon name="image" size={12} />
              <span>{att.name}</span>
              <span style={{ color: "var(--rose)" }}>×</span>
            </button>
          ))}
        </div>
      ) : null}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          void handlePickImages(e.target.files);
          e.target.value = "";
        }}
      />

      <div className="composer-dock">
        <button type="button" className="icon-btn" onClick={() => fileRef.current?.click()} title="上传图片">
          <Icon name="image" size={16} />
        </button>
        <textarea
          ref={textareaRef}
          rows={1}
          className="composer-input"
          placeholder={snapshot?.busy ? "正在执行，输入可排队…" : "发消息给助手…"}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
        {snapshot?.busy ? (
          <button
            type="button"
            className="icon-btn danger"
            onClick={() => void abortSession(currentSessionId)}
            title="中止回合"
          >
            <Icon name="stop" size={15} />
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn primary"
          disabled={!canSend}
          onClick={() => void handleSend()}
          title="发送"
        >
          <Icon name="send" size={15} />
        </button>
      </div>

      {modelSheetOpen ? (
        <div className="sheet-backdrop" onClick={() => setModelSheetOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div style={{ fontSize: 14, fontWeight: 650 }}>模型与思考深度</div>
              <span className="meta-tag tabular">{models.length} 个模型</span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
              <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 600 }}>思考等级</div>
              <div className="chips-row">
                {THINKING_LEVELS.map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`chip ${thinkingLabel === lvl ? "active" : ""}`}
                    onClick={() => void setSessionThinking(currentSessionId, lvl)}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>

            <div className="search-box" style={{ flexShrink: 0 }}>
              <Icon name="search" size={14} />
              <input
                type="text"
                placeholder={`搜索模型或服务商（共 ${models.length} 个）…`}
                value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)}
              />
            </div>

            <div className="sheet-scroll">
              {sortedFilteredModels.length === 0 ? (
                <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--muted)", fontSize: 12.5 }}>
                  无匹配模型
                </div>
              ) : (
                sortedFilteredModels.map((m) => {
                  const selected = snapshot?.model?.provider === m.provider && snapshot?.model?.id === m.id;
                  return (
                    <button
                      key={`${m.provider}:${m.id}`}
                      type="button"
                      className={`radio-card ${selected ? "selected" : ""}`}
                      onClick={() => {
                        void setSessionModel(currentSessionId, m.provider, m.id);
                        setModelSheetOpen(false);
                      }}
                    >
                      <span className="radio-circle" />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="truncate">{m.name}</div>
                        <div className="mono truncate" style={{ fontSize: 11, color: "var(--muted)", fontWeight: 400 }}>
                          {m.provider} · {m.id}
                        </div>
                      </div>
                      {selected ? <span className="tag tag-accent">当前</span> : null}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
