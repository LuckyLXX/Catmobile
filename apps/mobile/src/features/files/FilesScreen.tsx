import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Icon } from "../../components/Icon";
import { useAppStore } from "../../store/app-store";

export function FilesScreen() {
  const workspaces = useAppStore((s) => s.workspaces);
  const selectedWorkspace = useAppStore((s) => s.selectedWorkspace);
  const currentListing = useAppStore((s) => s.currentListing);
  const fileSearchResults = useAppStore((s) => s.fileSearchResults);
  const filePreview = useAppStore((s) => s.filePreview);
  const loadDirectory = useAppStore((s) => s.loadDirectory);
  const searchFiles = useAppStore((s) => s.searchFiles);
  const previewFile = useAppStore((s) => s.previewFile);
  const citeFileToChat = useAppStore((s) => s.citeFileToChat);
  const showToast = useAppStore((s) => s.showToast);

  const [mode, setMode] = useState<"tree" | "preview">("tree");
  const [query, setQuery] = useState("");

  const activeWs = selectedWorkspace ?? workspaces[0]?.path ?? "";

  useEffect(() => {
    if (activeWs && (!currentListing || currentListing.workspace !== activeWs)) {
      void loadDirectory(activeWs);
    }
  }, [activeWs]);

  async function openEntry(entry: { kind: "file" | "directory"; relativePath: string }) {
    if (!activeWs) return;
    try {
      if (entry.kind === "directory") {
        await loadDirectory(activeWs, entry.relativePath);
      } else {
        await previewFile(activeWs, entry.relativePath);
        setMode("preview");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  function goUp() {
    if (!activeWs || !currentListing?.relativePath) return;
    const parts = currentListing.relativePath.split("/").filter(Boolean);
    parts.pop();
    void loadDirectory(activeWs, parts.join("/"));
  }

  const entries = fileSearchResults ?? currentListing?.entries ?? [];

  return (
    <>
      <header className="app-header">
        <select
          className="field-select"
          style={{ flex: 1, minWidth: 0, padding: "6px 10px" }}
          value={activeWs}
          onChange={(e) => void loadDirectory(e.target.value)}
        >
          {workspaces.map((w) => (
            <option key={w.path} value={w.path}>{w.name} ({w.path})</option>
          ))}
        </select>
        <span className="tag tag-accent"><Icon name="lock" size={11} />只读</span>
      </header>

      <div className="screen-body" style={mode === "preview" ? { overflow: "hidden" } : undefined}>
        <div className="search-box">
          <Icon name="search" size={14} />
          <input
            type="text"
            placeholder="搜索工作区文件…"
            value={query}
            onChange={(e) => {
              const v = e.target.value;
              setQuery(v);
              if (activeWs) void searchFiles(activeWs, v);
            }}
          />
        </div>

        <div className="seg" style={{ width: "100%" }}>
          <button type="button" className={`seg-btn ${mode === "tree" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => setMode("tree")}>
            目录树
          </button>
          <button type="button" className={`seg-btn ${mode === "preview" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => setMode("preview")}>
            文件预览
          </button>
        </div>

        {mode === "tree" ? (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span className="mono truncate" style={{ fontSize: 11.5, color: "var(--muted)" }}>
                /{currentListing?.relativePath || ""}
              </span>
              {currentListing?.relativePath ? (
                <button type="button" className="btn btn-sm" onClick={goUp}>上一级</button>
              ) : null}
            </div>
            {entries.map((entry) => (
              <button
                key={entry.relativePath}
                type="button"
                className="file-row"
                onClick={() => void openEntry(entry)}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <Icon name={entry.kind === "directory" ? "folder" : "file"} size={15} style={{ color: "var(--accent)", flexShrink: 0 }} />
                  <span className="mono truncate" style={{ fontSize: 12.5 }}>{entry.name}</span>
                </span>
                <Icon name="right" size={14} style={{ color: "var(--subtle)", flexShrink: 0 }} />
              </button>
            ))}
          </>
        ) : !filePreview ? (
          <div className="card" style={{ textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
            请在目录树中选择一个文件查看
          </div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span className="mono truncate" style={{ fontSize: 11.5, color: "var(--muted)" }}>{filePreview.relativePath}</span>
              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(filePreview.relativePath);
                    showToast("已复制路径");
                  }}
                >
                  复制路径
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => citeFileToChat(filePreview.relativePath)}>
                  引用到对话
                </button>
              </div>
            </div>

            {filePreview.kind === "image" && filePreview.data ? (
              <div className="card" style={{ textAlign: "center" }}>
                <img
                  src={`data:${filePreview.mimeType ?? "image/png"};base64,${filePreview.data}`}
                  alt={filePreview.name}
                  style={{ maxWidth: "100%", borderRadius: 10 }}
                />
              </div>
            ) : filePreview.kind === "markdown" && filePreview.content !== undefined ? (
              <div className="card prose" style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{filePreview.content}</ReactMarkdown>
              </div>
            ) : (
              <div className="code-card">
                <pre className="code-pre">
                  {(filePreview.content ?? `[${filePreview.kind} 文件 · ${filePreview.size} bytes]`)
                    .split(/\r?\n/)
                    .map((line, i) => (
                      <div key={i} className="code-line">
                        <span className="ln tabular">{i + 1}</span>
                        <span>{line || " "}</span>
                      </div>
                    ))}
                </pre>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
