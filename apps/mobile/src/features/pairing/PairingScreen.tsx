import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { generateE2eeKeyBase64Url } from "@catmobile/protocol";
import { Icon } from "../../components/Icon";
import { ConnectionPill } from "../../components/ConnectionPill";
import { useAppStore } from "../../store/app-store";

export function PairingScreen() {
  const profiles = useAppStore((s) => s.profiles);
  const activeDeviceId = useAppStore((s) => s.activeDeviceId);
  const connection = useAppStore((s) => s.connection);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const setRoute = useAppStore((s) => s.setRoute);
  const pairWithUri = useAppStore((s) => s.pairWithUri);
  const saveAndConnectProfile = useAppStore((s) => s.saveAndConnectProfile);
  const connectSavedProfile = useAppStore((s) => s.connectSavedProfile);
  const removeProfile = useAppStore((s) => s.removeProfile);
  const reconnect = useAppStore((s) => s.reconnect);
  const enterDemoMode = useAppStore((s) => s.enterDemoMode);
  const showToast = useAppStore((s) => s.showToast);

  const [scanning, setScanning] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [pairUriInput, setPairUriInput] = useState("");
  const [deviceId, setDeviceId] = useState("pc-workstation");
  const [desktopName, setDesktopName] = useState("My PC");
  const [lanUrl, setLanUrl] = useState("ws://192.168.1.24:18765");
  const [relayUrl, setRelayUrl] = useState("");
  const [token, setToken] = useState("");
  const [e2eeKey, setE2eeKey] = useState("");
  const [busy, setBusy] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!scanning) {
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
        streamRef.current = null;
      }
      return;
    }

    let cancelled = false;
    let rafId = 0;

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        showToast("当前环境不支持摄像头扫码，请使用相册识别或粘贴链接");
        setScanning(false);
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false
        });
        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const tick = () => {
          if (cancelled) return;
          if (video.readyState >= 2 && ctx && video.videoWidth > 0) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(imgData.data, imgData.width, imgData.height);
            if (code?.data) {
              setScanning(false);
              void handleUriSubmit(code.data);
              return;
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch {
        showToast("无法打开摄像头，请检查权限或使用相册识别");
        setScanning(false);
      }
    }

    void startCamera();
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
        streamRef.current = null;
      }
    };
  }, [scanning]);

  async function handleUriSubmit(raw: string) {
    setBusy(true);
    try {
      await pairWithUri(raw);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleAlbumFile(file: File | undefined) {
    if (!file) return;
    try {
      const url = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("图片解码失败"));
        el.src = url;
      });
      URL.revokeObjectURL(url);
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 不可用");
      ctx.drawImage(img, 0, 0);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(imgData.data, imgData.width, imgData.height);
      if (!code?.data) {
        showToast("未在图片中识别到有效二维码");
        return;
      }
      await handleUriSubmit(code.data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleManualConnect() {
    if (!deviceId.trim() || !token.trim() || (!lanUrl.trim() && !relayUrl.trim())) {
      showToast("请填写 Device ID、Token 以及至少一个连接地址");
      return;
    }
    setBusy(true);
    try {
      await saveAndConnectProfile({
        deviceId: deviceId.trim(),
        desktopName: desktopName.trim() || deviceId.trim(),
        token: token.trim(),
        ...(lanUrl.trim() ? { lanUrl: lanUrl.trim() } : {}),
        ...(relayUrl.trim() ? { relayUrl: relayUrl.trim() } : {}),
        ...(e2eeKey.trim() ? { e2eeKey: e2eeKey.trim() } : {})
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="app-header">
        {profiles.length > 0 ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setRoute("sessions")}
            title="返回会话列表"
          >
            <Icon name="back" size={14} />
            返回对话
          </button>
        ) : (
          <div className="app-logo"><Icon name="mobile" size={16} /></div>
        )}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="app-h1 truncate">设备配对与通道</div>
          <div className="app-sub truncate">局域网直连优先 · 公网自动回落</div>
        </div>
        <ConnectionPill />
        <button
          type="button"
          className="icon-btn"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          title="切换主题"
        >
          <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
        </button>
      </header>

      <div className="screen-body">
        <div className="viewfinder">
          {scanning ? <video ref={videoRef} playsInline muted /> : null}
          <div className="vf-frame">
            <span className="vf-corner vf-tl" />
            <span className="vf-corner vf-tr" />
            <span className="vf-corner vf-bl" />
            <span className="vf-corner vf-br" />
            {!scanning ? <Icon name="qr" size={44} style={{ color: "rgba(255,255,255,0.28)" }} /> : null}
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ zIndex: 2 }}
            onClick={() => setScanning((v) => !v)}
          >
            <Icon name="qr" size={14} />
            {scanning ? "停止扫描" : "开启摄像头扫码"}
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: "none" }}
          onChange={(e) => {
            void handleAlbumFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={() => fileInputRef.current?.click()}>
            <Icon name="image" size={14} />
            从相册识别
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setManualOpen((v) => !v)}>
            <Icon name="server" size={14} />
            {manualOpen ? "收起手动输入" : "手动配置参数"}
          </button>
        </div>

        <div className="card" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="text"
            className="field-input"
            placeholder="或直接粘贴 catmobile://pair?..."
            value={pairUriInput}
            onChange={(e) => setPairUriInput(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !pairUriInput.trim()}
            onClick={() => void handleUriSubmit(pairUriInput)}
          >
            配对
          </button>
        </div>

        {manualOpen ? (
          <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 650 }}>手动添加桌面设备</div>

            <label className="field-group">
              <span className="field-label">桌面名称</span>
              <input type="text" className="field-input" placeholder="例如 My PC" value={desktopName} onChange={(e) => setDesktopName(e.target.value)} />
            </label>

            <label className="field-group">
              <span className="field-label">Device ID</span>
              <input type="text" className="field-input mono" placeholder="pc-workstation" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} />
            </label>

            <label className="field-group">
              <span className="field-label">局域网 WS 地址</span>
              <input type="text" className="field-input mono" placeholder="ws://192.168.1.24:18765" value={lanUrl} onChange={(e) => setLanUrl(e.target.value)} />
            </label>

            <label className="field-group">
              <span className="field-label">公网 Relay 地址（可选）</span>
              <input type="text" className="field-input mono" placeholder="wss://relay.example.com/ws" value={relayUrl} onChange={(e) => setRelayUrl(e.target.value)} />
            </label>

            <label className="field-group">
              <span className="field-label">配对 Token</span>
              <input type="password" className="field-input mono" placeholder="粘贴桌面端配对 Token" value={token} onChange={(e) => setToken(e.target.value)} />
            </label>

            <div className="field-group">
              <span className="field-label">E2EE 加密密钥（可选）</span>
              <div style={{ display: "flex", gap: 6 }}>
                <input type="text" className="field-input mono" placeholder="留空表示不启用或手动填入" value={e2eeKey} onChange={(e) => setE2eeKey(e.target.value)} />
                <button type="button" className="btn btn-sm" onClick={() => setE2eeKey(generateE2eeKeyBase64Url())}>生成</button>
              </div>
            </div>

            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleManualConnect()}>
              保存并连接
            </button>
          </section>
        ) : null}

        {profiles.map((p) => {
          const isCurrent = p.deviceId === activeDeviceId;
          return (
            <section key={p.deviceId} className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span className="app-logo" style={{ width: 28, height: 28 }}><Icon name="server" size={14} /></span>
                  <div style={{ minWidth: 0 }}>
                    <div className="truncate" style={{ fontSize: 13.5, fontWeight: 650 }}>{p.desktopName}</div>
                    <div className="mono truncate" style={{ fontSize: 11, color: "var(--muted)" }}>{p.deviceId}</div>
                  </div>
                </div>
                {isCurrent && connection.phase === "connected" ? (
                  <span className="tag tag-emerald">当前在线</span>
                ) : (
                  <span className="meta-tag">已保存</span>
                )}
              </div>

              {p.lanUrl ? (
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                  <span className="mono truncate" style={{ color: "var(--muted)" }}>{p.lanUrl}</span>
                  <span style={{ color: isCurrent && connection.channel === "lan" ? "var(--emerald)" : "var(--subtle)" }}>
                    {isCurrent && connection.channel === "lan" ? "LAN 活动中" : "内网"}
                  </span>
                </div>
              ) : null}

              {p.relayUrl ? (
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                  <span className="mono truncate" style={{ color: "var(--muted)" }}>{p.relayUrl}</span>
                  <span style={{ color: isCurrent && connection.channel === "relay" ? "var(--accent)" : "var(--subtle)" }}>
                    {isCurrent && connection.channel === "relay" ? "Relay 活动中" : "中转"}
                  </span>
                </div>
              ) : null}

              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", paddingTop: 2 }}>
                <button type="button" className="btn btn-rose-ghost btn-sm" onClick={() => removeProfile(p.deviceId)}>移除</button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => (isCurrent ? reconnect() : void connectSavedProfile(p.deviceId))}
                >
                  <Icon name="refresh" size={13} />
                  {isCurrent ? "重连探测" : "连接此设备"}
                </button>
              </div>
            </section>
          );
        })}

        <button type="button" className="btn" onClick={enterDemoMode} style={{ marginTop: 4 }}>
          进入离线界面演示模式
        </button>
      </div>
    </>
  );
}
