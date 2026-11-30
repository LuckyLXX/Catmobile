import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Icon } from "../../components/Icon";
import { ConnectionPill } from "../../components/ConnectionPill";
import { useAppStore } from "../../store/app-store";

const TERMINAL_ID = "main-pty";

const QUICK_KEYS = [
  { label: "Esc", seq: "\x1b" },
  { label: "Tab", seq: "\t" },
  { label: "Ctrl", seq: "CTRL" },
  { label: "^C", seq: "\x03" },
  { label: "|", seq: "|" },
  { label: "←", seq: "\x1b[D" },
  { label: "↑", seq: "\x1b[A" },
  { label: "↓", seq: "\x1b[B" },
  { label: "→", seq: "\x1b[C" },
  { label: "/", seq: "/" }
];

export function TerminalScreen() {
  const sshHosts = useAppStore((s) => s.sshHosts);
  const terminalBuffers = useAppStore((s) => s.terminalBuffers);
  const sshBuffers = useAppStore((s) => s.sshBuffers);
  const sshStatuses = useAppStore((s) => s.sshStatuses);
  const sshFingerprints = useAppStore((s) => s.sshFingerprints);
  const sshPasswordPrompts = useAppStore((s) => s.sshPasswordPrompts);

  const createPty = useAppStore((s) => s.createPty);
  const sendPtyInput = useAppStore((s) => s.sendPtyInput);
  const resizePty = useAppStore((s) => s.resizePty);
  const connectSsh = useAppStore((s) => s.connectSsh);
  const sendSshInput = useAppStore((s) => s.sendSshInput);
  const resizeSsh = useAppStore((s) => s.resizeSsh);
  const killSsh = useAppStore((s) => s.killSsh);
  const dismissSshFingerprint = useAppStore((s) => s.dismissSshFingerprint);
  const dismissSshPassword = useAppStore((s) => s.dismissSshPassword);
  const showToast = useAppStore((s) => s.showToast);

  const [tab, setTab] = useState<"pty" | "ssh">("pty");
  const [activeSshTermId, setActiveSshTermId] = useState<string>();
  const [activeSshHostId, setActiveSshHostId] = useState<string>();
  const [ctrlArmed, setCtrlArmed] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [rememberPw, setRememberPw] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const writtenLenRef = useRef(0);

  const activeBufferKey = tab === "pty" ? TERMINAL_ID : (activeSshTermId ?? "");
  const currentBuffer = tab === "pty"
    ? (terminalBuffers[TERMINAL_ID] ?? "")
    : (activeSshTermId ? (sshBuffers[activeSshTermId] ?? "") : "");

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (tab === "ssh" && !activeSshTermId) return;

    const term = new Terminal({
      fontFamily: "var(--font-mono)",
      fontSize: 12,
      cursorBlink: true,
      theme: {
        background: "#0c0e12",
        foreground: "#e4e7ef",
        cursor: "#3b82f6"
      }
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    xtermRef.current = term;
    fitRef.current = fit;
    writtenLenRef.current = 0;

    if (tab === "pty" && !terminalBuffers[TERMINAL_ID]) {
      void createPty(TERMINAL_ID, term.cols || 60, term.rows || 20).catch((err) => {
        showToast(err instanceof Error ? err.message : String(err));
      });
    }

    const onDataDisp = term.onData((data) => {
      let out = data;
      if (ctrlArmed && data.length === 1) {
        const code = data.toUpperCase().charCodeAt(0) - 64;
        if (code >= 1 && code <= 26) out = String.fromCharCode(code);
        setCtrlArmed(false);
      }
      if (tab === "pty") {
        void sendPtyInput(TERMINAL_ID, out);
      } else if (activeSshTermId) {
        void sendSshInput(activeSshTermId, out);
      }
    });

    let rafId = 0;
    const syncFit = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        fit.fit();
        if (tab === "pty") {
          void resizePty(TERMINAL_ID, term.cols, term.rows);
        } else if (activeSshTermId) {
          void resizeSsh(activeSshTermId, term.cols, term.rows);
        }
      });
    };

    window.addEventListener("resize", syncFit);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(syncFit) : undefined;
    ro?.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", syncFit);
      ro?.disconnect();
      onDataDisp.dispose();
      term.dispose();
      xtermRef.current = null;
      fitRef.current = null;
    };
  }, [tab, activeSshTermId]);

  useEffect(() => {
    const term = xtermRef.current;
    if (!term) return;
    if (currentBuffer.length > writtenLenRef.current) {
      term.write(currentBuffer.slice(writtenLenRef.current));
      writtenLenRef.current = currentBuffer.length;
    }
  }, [currentBuffer, activeBufferKey]);

  function sendQuickKey(seq: string) {
    if (seq === "CTRL") {
      setCtrlArmed((v) => !v);
      return;
    }
    if (tab === "pty") {
      void sendPtyInput(TERMINAL_ID, seq);
    } else if (activeSshTermId) {
      void sendSshInput(activeSshTermId, seq);
    }
    xtermRef.current?.focus();
  }

  function handleConnectHost(hostId: string) {
    const tid = `ssh-${hostId}`;
    setActiveSshTermId(tid);
    setActiveSshHostId(hostId);
    void connectSsh({ terminalId: tid, hostId, cols: 60, rows: 20 });
  }

  const pendingFp = activeSshTermId ? sshFingerprints[activeSshTermId] : undefined;
  const pendingPw = activeSshTermId ? sshPasswordPrompts[activeSshTermId] : undefined;

  return (
    <>
      <header className="app-header">
        <div className="seg" style={{ flex: 1 }}>
          <button type="button" className={`seg-btn ${tab === "pty" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => setTab("pty")}>
            本地 PTY
          </button>
          <button type="button" className={`seg-btn ${tab === "ssh" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => setTab("ssh")}>
            SSH 主机 ({sshHosts.length})
          </button>
        </div>
        <ConnectionPill />
      </header>

      {tab === "pty" || activeSshTermId ? (
        <div className="screen-body" style={{ overflow: "hidden", gap: 8 }}>
          {tab === "ssh" && activeSshTermId ? (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span className="mono truncate" style={{ fontSize: 12, color: "var(--muted)" }}>
                {activeSshTermId} · {sshStatuses[activeSshTermId] ?? "connecting"}
              </span>
              <button
                type="button"
                className="btn btn-rose-ghost btn-sm"
                onClick={() => {
                  void killSsh(activeSshTermId);
                  setActiveSshTermId(undefined);
                }}
              >
                断开返回
              </button>
            </div>
          ) : null}

          {pendingFp && activeSshHostId ? (
            <div className="card" style={{ borderColor: "var(--amber-border)", background: "var(--amber-soft)", display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12.5, fontWeight: 650, color: "var(--amber)" }}>首次连接主机指纹确认 (TOFU)</div>
              <div className="cmd-box">{pendingFp.fingerprint}</div>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-sm" onClick={() => dismissSshFingerprint(activeSshTermId!)}>取消</button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    dismissSshFingerprint(activeSshTermId!);
                    void connectSsh({ terminalId: activeSshTermId!, hostId: activeSshHostId, cols: 60, rows: 20, trustFingerprint: true });
                  }}
                >
                  信任并连接
                </button>
              </div>
            </div>
          ) : null}

          {pendingPw ? (
            <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12.5, fontWeight: 650 }}>输入 SSH 密码（{pendingPw.username}@{pendingPw.host}）</div>
              <input type="password" className="field-input" value={passwordInput} onChange={(e) => setPasswordInput(e.target.value)} placeholder="密码不会回传" />
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--muted)" }}>
                <input type="checkbox" checked={rememberPw} onChange={(e) => setRememberPw(e.target.checked)} />
                由桌面端 safeStorage 加密记住
              </label>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-sm" onClick={() => dismissSshPassword(pendingPw.terminalId)}>取消</button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    const pw = passwordInput;
                    setPasswordInput("");
                    dismissSshPassword(pendingPw.terminalId);
                    void connectSsh({
                      terminalId: pendingPw.terminalId,
                      hostId: pendingPw.hostId,
                      cols: 60,
                      rows: 20,
                      password: pw,
                      rememberPassword: rememberPw
                    });
                  }}
                >
                  连接
                </button>
              </div>
            </div>
          ) : null}

          <div ref={containerRef} className="term-box" />

          <div className="keybar">
            {QUICK_KEYS.map((k) => (
              <button
                key={k.label}
                type="button"
                className={`keycap ${k.seq === "CTRL" && ctrlArmed ? "active" : ""}`}
                onClick={() => sendQuickKey(k.seq)}
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="screen-body">
          {sshHosts.length === 0 ? (
            <div className="card" style={{ textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
              桌面端暂未配置 SSH 主机
            </div>
          ) : (
            sshHosts.map((h) => (
              <section key={h.id} className="card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span className={`dot ${h.connected ? "dot-emerald" : "dot-subtle"}`} />
                    <span className="truncate" style={{ fontSize: 13.5, fontWeight: 650 }}>{h.name}</span>
                  </div>
                  <div className="mono truncate" style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>
                    {h.username}@{h.host}:{h.port}
                  </div>
                </div>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => handleConnectHost(h.id)}>
                  <Icon name="terminal" size={13} />
                  连接
                </button>
              </section>
            ))
          )}
        </div>
      )}
    </>
  );
}
