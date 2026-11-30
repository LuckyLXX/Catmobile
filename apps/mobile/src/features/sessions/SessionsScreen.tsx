import { useEffect, useMemo, useState } from "react";
import { Icon } from "../../components/Icon";
import { ConnectionPill } from "../../components/ConnectionPill";
import { useAppStore } from "../../store/app-store";

type FilterKind = "all" | "running" | "done";
const PAGE_SIZE = 40;

function formatRelative(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return "较早";
}

function workspaceName(path: string): string {
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function formatSessionTitle(raw: string): string {
  const cleaned = raw
    .replace(/\[Image omitted:[^\]]*\]/giu, "[图片]")
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned || "未命名会话";
}

export function SessionsScreen() {
  const desktopName = useAppStore((s) => s.desktopName);
  const sessions = useAppStore((s) => s.sessions);
  const activeDesktopSessionId = useAppStore((s) => s.activeDesktopSessionId);
  const permissions = useAppStore((s) => s.permissions);
  const questions = useAppStore((s) => s.questions);
  const workspaces = useAppStore((s) => s.workspaces);
  const setRoute = useAppStore((s) => s.setRoute);
  const openSession = useAppStore((s) => s.openSession);
  const createBackgroundSession = useAppStore((s) => s.createBackgroundSession);
  const showToast = useAppStore((s) => s.showToast);

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKind>("all");
  const [displayLimit, setDisplayLimit] = useState(PAGE_SIZE);
  const [newSheetOpen, setNewSheetOpen] = useState(false);
  const [pickedWs, setPickedWs] = useState(workspaces[0]?.path ?? "");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setDisplayLimit(PAGE_SIZE);
  }, [filter, query]);

  const nonArchived = useMemo(() => sessions.filter((s) => !s.archived), [sessions]);
  const runningCount = useMemo(
    () => nonArchived.filter((s) => s.runStatus === "running").length,
    [nonArchived]
  );
  const doneCount = useMemo(
    () => nonArchived.filter((s) => s.runStatus === "completed" || Boolean(s.completedAt)).length,
    [nonArchived]
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return nonArchived.filter((s) => {
      if (filter === "running" && s.runStatus !== "running") return false;
      if (filter === "done" && s.runStatus !== "completed" && !s.completedAt) return false;
      if (q) {
        return (
          s.title.toLowerCase().includes(q) ||
          s.workspace.toLowerCase().includes(q) ||
          (s.agentName ?? s.agentId).toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [nonArchived, filter, query]);

  const rendered = visible.slice(0, displayLimit);
  const remaining = Math.max(0, visible.length - rendered.length);
  const pendingTotal = permissions.length + questions.length;

  async function handleCreate() {
    setCreating(true);
    try {
      await createBackgroundSession(pickedWs || workspaces[0]?.path);
      setNewSheetOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <header className="app-header">
        <div className="app-title-group">
          <button type="button" className="app-logo" onClick={() => setRoute("pairing")} title="设备配对">
            <Icon name="mobile" size={16} />
          </button>
          <div style={{ minWidth: 0 }}>
            <div className="app-h1">ChatAnyTime</div>
            <div className="app-sub truncate">{desktopName}</div>
          </div>
        </div>
        <ConnectionPill />
        <button type="button" className="icon-btn" onClick={() => setSearchOpen((v) => !v)} title="搜索会话">
          <Icon name="search" size={16} />
        </button>
        <button type="button" className="icon-btn primary" onClick={() => setNewSheetOpen(true)} title="后台新建会话">
          <Icon name="plus" size={16} />
        </button>
      </header>

      <div className="screen-toolbar">
        {searchOpen ? (
          <div className="search-box">
            <Icon name="search" size={14} />
            <input
              type="text"
              placeholder="搜索话题、角色或工作区…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <button
                type="button"
                className="meta-tag"
                style={{ cursor: "pointer", flexShrink: 0 }}
                onClick={() => setQuery("")}
              >
                清除
              </button>
            ) : null}
          </div>
        ) : null}

        {pendingTotal > 0 ? (
          <button type="button" className="banner-amber" onClick={() => setRoute("approvals")}>
            <div style={{ minWidth: 0 }}>
              <div className="banner-amber-title">
                <Icon name="shield" size={14} />
                <span className="tabular">{pendingTotal} 项等待确认</span>
              </div>
              <div className="banner-amber-sub truncate">
                {permissions[0]?.summary || questions[0]?.questions[0]?.text || "点击前往远程处理"}
              </div>
            </div>
            <Icon name="right" size={16} />
          </button>
        ) : null}

        <div className="chips-row">
          <button type="button" className={`chip ${filter === "all" ? "active" : ""}`} onClick={() => setFilter("all")}>
            全部 ({nonArchived.length})
          </button>
          <button type="button" className={`chip ${filter === "running" ? "active" : ""}`} onClick={() => setFilter("running")}>
            运行中 ({runningCount})
          </button>
          <button type="button" className={`chip ${filter === "done" ? "active" : ""}`} onClick={() => setFilter("done")}>
            已完成 ({doneCount})
          </button>
        </div>
      </div>

      <div className="screen-body">
        {rendered.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: "28px 16px", color: "var(--muted)", fontSize: 13 }}>
            暂无匹配的会话
          </div>
        ) : (
          <>
            {rendered.map((s) => {
              const isRunning = s.runStatus === "running";
              const isDone = s.runStatus === "completed" || Boolean(s.completedAt);
              const isDesktopActive = s.id === activeDesktopSessionId;
              return (
                <button key={s.id} type="button" className="session-card" onClick={() => void openSession(s.id)}>
                  <div className="session-top">
                    <div className="session-title-row">
                      {isRunning ? (
                        <span className="dot dot-emerald dot-pulse" />
                      ) : isDone ? (
                        <span style={{ color: "var(--emerald)", display: "inline-flex" }}><Icon name="check" size={13} /></span>
                      ) : (
                        <span className="dot dot-subtle" />
                      )}
                      <span className="session-title truncate">{formatSessionTitle(s.title)}</span>
                    </div>
                    <span className="session-time tabular">{formatRelative(s.modifiedAt)}</span>
                  </div>
                  <div className="session-meta">
                    <span className="meta-tag">{workspaceName(s.workspace)}</span>
                    <span className="meta-tag">{s.agentName ?? s.agentId}</span>
                    {isDesktopActive ? <span className="tag tag-accent">桌面焦点</span> : null}
                  </div>
                  {s.preview ? <div className="session-preview truncate">{formatSessionTitle(s.preview)}</div> : null}
                </button>
              );
            })}

            {remaining > 0 ? (
              <button
                type="button"
                className="btn"
                style={{ width: "100%" }}
                onClick={() => setDisplayLimit((n) => n + PAGE_SIZE)}
              >
                加载更多会话（还有 {remaining} 条）
              </button>
            ) : null}
          </>
        )}
      </div>

      {newSheetOpen ? (
        <div className="sheet-backdrop" onClick={() => setNewSheetOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div style={{ fontSize: 14, fontWeight: 650 }}>新建后台会话</div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>
              通过 <span className="mono">activate: false</span> 创建，不会抢占电脑当前工作区和焦点。
            </div>
            <div className="field-group">
              <span className="field-label">选择工作区</span>
              <select
                className="field-select"
                value={pickedWs || workspaces[0]?.path || ""}
                onChange={(e) => setPickedWs(e.target.value)}
              >
                {workspaces.map((w) => (
                  <option key={w.path} value={w.path}>{w.name} ({w.path})</option>
                ))}
              </select>
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className="btn" onClick={() => setNewSheetOpen(false)}>取消</button>
              <button type="button" className="btn btn-primary" disabled={creating} onClick={() => void handleCreate()}>
                {creating ? "创建中…" : "创建并进入"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
