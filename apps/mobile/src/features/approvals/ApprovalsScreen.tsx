import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { RemoteQuestionRequest } from "@catmobile/protocol";
import { Icon } from "../../components/Icon";
import { ConnectionPill } from "../../components/ConnectionPill";
import { useAppStore } from "../../store/app-store";

function QuestionCard({ req }: { req: RemoteQuestionRequest }) {
  const models = useAppStore((s) => s.models);
  const resolveQuestion = useAppStore((s) => s.resolveQuestion);

  const q = req.questions[0];
  const [selected, setSelected] = useState<string[]>(q?.options[0] ? [q.options[0]] : []);
  const [textAns, setTextAns] = useState("");
  const [feedback, setFeedback] = useState("");
  const [handoffModel, setHandoffModel] = useState(models[0] ? `${models[0].provider}::${models[0].id}` : "");
  const [detailOpen, setDetailOpen] = useState(false);

  if (!q) return null;

  const isHandoff = Boolean(q.handoffOption && selected.includes(q.handoffOption));
  const isFeedback = Boolean(q.feedbackOption && selected.includes(q.feedbackOption));

  function toggleOption(opt: string) {
    if (q!.type === "multiple") {
      setSelected((prev) => prev.includes(opt) ? prev.filter((x) => x !== opt) : [...prev, opt]);
    } else {
      setSelected([opt]);
    }
  }

  function handleSubmit() {
    if (q!.type === "text") {
      void resolveQuestion(req.id, [textAns.trim()]);
      return;
    }
    if (isFeedback) {
      const val = feedback.trim() || q!.feedbackOption!;
      void resolveQuestion(req.id, [val]);
      return;
    }
    if (isHandoff && handoffModel.includes("::")) {
      const [provider, id] = handoffModel.split("::");
      void resolveQuestion(req.id, selected, provider && id ? { provider, id } : undefined);
      return;
    }
    void resolveQuestion(req.id, selected);
  }

  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span className="tag tag-accent">{q.handoffOption ? "计划审查" : "提问确认"}</span>
        <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>{req.sessionId.slice(0, 8)}</span>
      </div>

      <div style={{ fontSize: 13.5, fontWeight: 600, lineHeight: 1.4 }}>{q.text}</div>

      {q.detail ? (
        <div style={{ border: "1px solid var(--border)", borderRadius: 10, background: "var(--raised)" }}>
          <button type="button" className="thinking-head" onClick={() => setDetailOpen((v) => !v)}>
            <span>查看详细内容</span>
            <Icon name="chevron" size={13} />
          </button>
          {detailOpen ? (
            <div className="thinking-body prose">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{q.detail}</ReactMarkdown>
            </div>
          ) : null}
        </div>
      ) : null}

      {q.type === "text" ? (
        <textarea
          rows={3}
          className="field-textarea"
          placeholder="输入回复…"
          value={textAns}
          onChange={(e) => setTextAns(e.target.value)}
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {q.options.map((opt) => (
            <button
              key={opt}
              type="button"
              className={`radio-card ${selected.includes(opt) ? "selected" : ""}`}
              onClick={() => toggleOption(opt)}
            >
              <span className="radio-circle" />
              <span>{opt}</span>
            </button>
          ))}
        </div>
      )}

      {isHandoff && models.length > 0 ? (
        <select className="field-select" value={handoffModel} onChange={(e) => setHandoffModel(e.target.value)}>
          {models.map((m) => (
            <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>{m.name}</option>
          ))}
        </select>
      ) : null}

      {isFeedback ? (
        <textarea
          rows={2}
          className="field-textarea"
          placeholder="输入修改意见…"
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
        />
      ) : null}

      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="btn" onClick={() => void resolveQuestion(req.id, undefined)}>取消</button>
        <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={handleSubmit}>提交决定</button>
      </div>
    </section>
  );
}

export function ApprovalsScreen() {
  const permissions = useAppStore((s) => s.permissions);
  const questions = useAppStore((s) => s.questions);
  const resolvePermission = useAppStore((s) => s.resolvePermission);

  const total = permissions.length + questions.length;

  return (
    <>
      <header className="app-header">
        <div className="app-title-group">
          <div style={{ minWidth: 0 }}>
            <div className="app-h1">审批与提问</div>
            <div className="app-sub">远程放行 · 实时同步桌面端</div>
          </div>
        </div>
        <ConnectionPill />
      </header>

      <div className="screen-body">
        {total === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: "32px 16px", display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
            <div style={{ width: 40, height: 40, borderRadius: 12, background: "var(--emerald-soft)", color: "var(--emerald)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Icon name="check" size={20} />
            </div>
            <div style={{ fontSize: 14, fontWeight: 650 }}>暂无待处理审批</div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>桌面需要你确认权限或计划时会第一时间推送到这里。</div>
          </div>
        ) : null}

        {permissions.map((perm) => (
          <section key={perm.id} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span className="tag tag-amber">{perm.risk.toUpperCase()}</span>
              <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>{perm.toolName}</span>
            </div>
            <div style={{ fontSize: 13.5, fontWeight: 600, lineHeight: 1.4 }}>{perm.summary}</div>
            <div className="cmd-box">{typeof perm.args === "string" ? perm.args : JSON.stringify(perm.args)}</div>
            <div className="btn-row-3">
              <button type="button" className="btn btn-rose-ghost btn-sm" onClick={() => void resolvePermission(perm.id, "deny")}>拒绝</button>
              <button type="button" className="btn btn-sm" onClick={() => void resolvePermission(perm.id, "allow-once")}>仅本次</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void resolvePermission(perm.id, "allow-session")}>本会话允许</button>
            </div>
          </section>
        ))}

        {questions.map((q) => (
          <QuestionCard key={q.id} req={q} />
        ))}
      </div>
    </>
  );
}
