import { useCallback, useEffect, useRef, useState } from "react";
import type { TouchEvent as ReactTouchEvent } from "react";
import jsQR from "jsqr";
import { generateE2eeKeyBase64Url } from "@catmobile/protocol";
import { Icon } from "../../components/Icon";
import { ConnectionPill } from "../../components/ConnectionPill";
import {
  clampZoom,
  computeDecodeCrop,
  computePinchZoom,
  computeViewfinderAspectRatio,
  computeZoomStepDelta,
  formatCameraShortLabel,
  formatZoomLabel,
  rankCameras,
  resolveZoomConfig,
  shouldSwitchToPreferredCamera,
  type CameraDeviceCandidate,
  type ExtendedMediaTrackCapabilities,
  type ExtendedMediaTrackConstraintSet,
  type ExtendedMediaTrackSettings,
  type ZoomConfig
} from "../../lib/camera-scanner";
import { useAppStore } from "../../store/app-store";

const DEFAULT_DIGITAL_ZOOM: ZoomConfig = {
  mode: "digital",
  min: 1,
  max: 4,
  step: 0.1,
  defaultZoom: 1
};

const QR_SCAN_INTERVAL_MS = 100;

function isPermissionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  return name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError";
}

async function openCameraStream(deviceId?: string | null): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = deviceId
    ? [
        { video: { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
        { video: { deviceId: { exact: deviceId } }, audio: false }
      ]
    : [
        { video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
        { video: { facingMode: { ideal: "environment" } }, audio: false },
        { video: true, audio: false }
      ];

  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastError = err;
      if (isPermissionError(err)) {
        throw err;
      }
    }
  }
  throw lastError ?? new Error("无法打开摄像头");
}

function getTouchDistance(touches: ReactTouchEvent["touches"]): number {
  const t0 = touches[0];
  const t1 = touches[1];
  if (!t0 || !t1) return 0;
  const dx = t0.clientX - t1.clientX;
  const dy = t0.clientY - t1.clientY;
  return Math.hypot(dx, dy);
}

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
  const [cameras, setCameras] = useState<CameraDeviceCandidate[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);
  const [activeCameraId, setActiveCameraId] = useState<string | null>(null);
  const [zoomConfig, setZoomConfig] = useState<ZoomConfig>(DEFAULT_DIGITAL_ZOOM);
  const [zoom, setZoom] = useState(1);
  const [videoAspectRatio, setVideoAspectRatio] = useState(0.75);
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
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const zoomConfigRef = useRef<ZoomConfig>(DEFAULT_DIGITAL_ZOOM);
  const zoomRef = useRef(1);
  const pendingZoomRef = useRef<number | null>(null);
  const applyingZoomRef = useRef(false);
  const pinchRef = useRef<{ startDistance: number; startZoom: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const applyZoomValue = useCallback((rawValue: number) => {
    const cfg = zoomConfigRef.current;
    const next = clampZoom(rawValue, cfg.min, cfg.max);
    zoomRef.current = next;
    setZoom(next);

    if (cfg.mode !== "hardware" || !trackRef.current) {
      return;
    }

    pendingZoomRef.current = next;
    if (applyingZoomRef.current) {
      return;
    }

    applyingZoomRef.current = true;
    void (async () => {
      try {
        while (pendingZoomRef.current !== null) {
          const target = pendingZoomRef.current;
          pendingZoomRef.current = null;
          const track = trackRef.current;
          if (!track || track.readyState !== "live") break;
          const constraint: ExtendedMediaTrackConstraintSet = { zoom: target };
          await track.applyConstraints({ advanced: [constraint] });
        }
      } catch {
        const clamped = clampZoom(
          zoomRef.current,
          DEFAULT_DIGITAL_ZOOM.min,
          DEFAULT_DIGITAL_ZOOM.max
        );
        zoomConfigRef.current = DEFAULT_DIGITAL_ZOOM;
        zoomRef.current = clamped;
        setZoomConfig(DEFAULT_DIGITAL_ZOOM);
        setZoom(clamped);
      } finally {
        applyingZoomRef.current = false;
      }
    })();
  }, []);

  useEffect(() => {
    if (!scanning) {
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
        streamRef.current = null;
      }
      trackRef.current = null;
      pendingZoomRef.current = null;
      pinchRef.current = null;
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
        let targetDeviceId = selectedCameraId;
        if (!targetDeviceId && navigator.mediaDevices.enumerateDevices) {
          try {
            const preDevices = await navigator.mediaDevices.enumerateDevices();
            const hasLabels = preDevices.some((d) => d.kind === "videoinput" && d.label.trim().length > 0);
            if (hasLabels) {
              const preRanked = rankCameras(preDevices);
              if (preRanked[0]?.isBack) {
                targetDeviceId = preRanked[0].deviceId;
              }
            }
          } catch {
            // Ignore pre-enumeration errors before permission is granted.
          }
        }

        let stream = await openCameraStream(targetDeviceId);
        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        let track = stream.getVideoTracks()[0] ?? null;
        let ranked: CameraDeviceCandidate[] = [];

        if (navigator.mediaDevices.enumerateDevices) {
          try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            ranked = rankCameras(devices);
            if (!cancelled) {
              setCameras(ranked);
            }
            const currentSettings = track?.getSettings?.() as ExtendedMediaTrackSettings | undefined;
            const currentId = currentSettings?.deviceId;
            if (!selectedCameraId) {
              const preferred = shouldSwitchToPreferredCamera(currentId, ranked);
              if (preferred) {
                for (const t of stream.getTracks()) t.stop();
                try {
                  stream = await openCameraStream(preferred.deviceId);
                } catch {
                  stream = await openCameraStream(null);
                }
                if (cancelled) {
                  for (const t of stream.getTracks()) t.stop();
                  return;
                }
                track = stream.getVideoTracks()[0] ?? null;
              }
            }
          } catch {
            // Ignore enumerateDevices errors and keep current stream.
          }
        }

        streamRef.current = stream;
        trackRef.current = track;

        const settings = (track?.getSettings?.() ?? null) as ExtendedMediaTrackSettings | null;
        const caps = (track?.getCapabilities?.() ?? null) as ExtendedMediaTrackCapabilities | null;
        const resolvedId = settings?.deviceId ?? targetDeviceId ?? ranked[0]?.deviceId ?? null;
        setActiveCameraId(resolvedId);

        if (track && Array.isArray(caps?.focusMode) && caps.focusMode.includes("continuous")) {
          try {
            const focusConstraint: ExtendedMediaTrackConstraintSet = { focusMode: "continuous" };
            await track.applyConstraints({ advanced: [focusConstraint] });
          } catch {
            // Best-effort continuous autofocus.
          }
        }

        let nextZoomConfig = resolveZoomConfig(caps);
        if (track && nextZoomConfig.mode === "hardware") {
          const initialZoom = nextZoomConfig.defaultZoom;
          if (settings?.zoom === undefined || Math.abs(settings.zoom - initialZoom) > 0.01) {
            try {
              const zoomConstraint: ExtendedMediaTrackConstraintSet = { zoom: initialZoom };
              await track.applyConstraints({ advanced: [zoomConstraint] });
            } catch {
              nextZoomConfig = DEFAULT_DIGITAL_ZOOM;
            }
          }
        }

        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        zoomConfigRef.current = nextZoomConfig;
        zoomRef.current = nextZoomConfig.defaultZoom;
        setZoomConfig(nextZoomConfig);
        setZoom(nextZoomConfig.defaultZoom);

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        if (cancelled) return;

        let lastRatioWidth = 0;
        let lastRatioHeight = 0;
        const syncVideoRatio = () => {
          if (
            video.videoWidth > 0 &&
            video.videoHeight > 0 &&
            (video.videoWidth !== lastRatioWidth || video.videoHeight !== lastRatioHeight)
          ) {
            lastRatioWidth = video.videoWidth;
            lastRatioHeight = video.videoHeight;
            setVideoAspectRatio(computeViewfinderAspectRatio(video.videoWidth, video.videoHeight));
          }
        };
        syncVideoRatio();

        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        let lastScanAt = 0;
        const tick = (now: number) => {
          if (cancelled) return;
          if (video.readyState >= 2 && ctx && video.videoWidth > 0) {
            syncVideoRatio();
            if (now - lastScanAt >= QR_SCAN_INTERVAL_MS) {
              lastScanAt = now;
              const digitalZoom = zoomConfigRef.current.mode === "digital" ? zoomRef.current : 1;
              const crop = computeDecodeCrop(video.videoWidth, video.videoHeight, digitalZoom);
              if (canvas.width !== crop.dw || canvas.height !== crop.dh) {
                canvas.width = crop.dw;
                canvas.height = crop.dh;
              }
              ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.dw, crop.dh);
              const imgData = ctx.getImageData(0, 0, crop.dw, crop.dh);
              const code = jsQR(imgData.data, imgData.width, imgData.height);
              if (code?.data) {
                setScanning(false);
                void handleUriSubmit(code.data);
                return;
              }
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
      pendingZoomRef.current = null;
      pinchRef.current = null;
      trackRef.current = null;
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
        streamRef.current = null;
      }
    };
  }, [scanning, selectedCameraId]);

  const activeCameraIndex = cameras.findIndex((c) => c.deviceId === activeCameraId);

  function handleSwitchCamera() {
    if (cameras.length < 2) return;
    const nextIdx = activeCameraIndex >= 0 ? (activeCameraIndex + 1) % cameras.length : 1;
    const next = cameras[nextIdx];
    if (next) {
      setSelectedCameraId(next.deviceId);
    }
  }

  function handleResetZoom() {
    const cfg = zoomConfigRef.current;
    if (Math.abs(zoomRef.current - cfg.defaultZoom) > 0.05) {
      applyZoomValue(cfg.defaultZoom);
    } else if (cfg.min < cfg.defaultZoom - 0.05) {
      applyZoomValue(cfg.min);
    } else {
      applyZoomValue(cfg.defaultZoom);
    }
  }

  function handleViewfinderTouchStart(e: ReactTouchEvent<HTMLDivElement>) {
    if (!scanning || e.touches.length !== 2) return;
    pinchRef.current = {
      startDistance: getTouchDistance(e.touches),
      startZoom: zoomRef.current
    };
  }

  function handleViewfinderTouchMove(e: ReactTouchEvent<HTMLDivElement>) {
    if (!scanning || e.touches.length !== 2 || !pinchRef.current) return;
    const cfg = zoomConfigRef.current;
    const next = computePinchZoom(
      pinchRef.current.startZoom,
      pinchRef.current.startDistance,
      getTouchDistance(e.touches),
      cfg.min,
      cfg.max
    );
    applyZoomValue(next);
  }

  function handleViewfinderTouchEnd(e: ReactTouchEvent<HTMLDivElement>) {
    if (e.touches.length < 2) {
      pinchRef.current = null;
    }
  }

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
        {connection.phase !== "connected" && connection.error ? (
          <div
            className="card"
            role="alert"
            style={{ borderColor: "var(--rose)", fontSize: 12.5, lineHeight: 1.5 }}
          >
            <div style={{ fontWeight: 650, color: "var(--rose)" }}>连接未成功</div>
            <div style={{ marginTop: 2 }}>{connection.error}</div>
          </div>
        ) : null}
        <div
          className={`viewfinder${scanning ? " scanning" : ""}`}
          style={scanning ? { aspectRatio: String(videoAspectRatio) } : undefined}
          onTouchStart={handleViewfinderTouchStart}
          onTouchMove={handleViewfinderTouchMove}
          onTouchEnd={handleViewfinderTouchEnd}
          onTouchCancel={handleViewfinderTouchEnd}
        >
          {scanning ? (
            <video
              ref={videoRef}
              playsInline
              muted
              style={
                zoomConfig.mode === "digital" && zoom > 1
                  ? { transform: `scale(${zoom})` }
                  : undefined
              }
            />
          ) : null}

          {scanning ? (
            <div
              className="vf-topbar"
              onTouchStart={(e) => e.stopPropagation()}
              onTouchMove={(e) => e.stopPropagation()}
            >
              {cameras.length > 1 ? (
                <button
                  type="button"
                  className="vf-pill-btn"
                  onClick={handleSwitchCamera}
                  title="切换摄像头镜头"
                >
                  <Icon name="refresh" size={13} />
                  {formatCameraShortLabel(
                    cameras[activeCameraIndex >= 0 ? activeCameraIndex : 0],
                    activeCameraIndex >= 0 ? activeCameraIndex : 0,
                    cameras.length
                  )}
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                className="vf-pill-btn vf-stop-btn"
                onClick={() => {
                  setScanning(false);
                  setSelectedCameraId(null);
                }}
              >
                <Icon name="stop" size={12} />
                停止扫描
              </button>
            </div>
          ) : null}

          <div className={`vf-frame${scanning ? " scanning" : ""}`}>
            <span className="vf-corner vf-tl" />
            <span className="vf-corner vf-tr" />
            <span className="vf-corner vf-bl" />
            <span className="vf-corner vf-br" />
            {!scanning ? <Icon name="qr" size={44} style={{ color: "rgba(255,255,255,0.28)" }} /> : null}
          </div>

          {!scanning ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ zIndex: 2 }}
              onClick={() => {
                setSelectedCameraId(null);
                setScanning(true);
              }}
            >
              <Icon name="qr" size={14} />
              开启摄像头扫码
            </button>
          ) : (
            <div
              className="vf-zoom-bar"
              onTouchStart={(e) => e.stopPropagation()}
              onTouchMove={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="vf-zoom-btn"
                aria-label="缩小"
                disabled={zoom <= zoomConfig.min + 0.001}
                onClick={() => applyZoomValue(zoom - computeZoomStepDelta(zoomConfig))}
              >
                −
              </button>
              <input
                type="range"
                className="vf-zoom-slider"
                aria-label="缩放倍率"
                min={zoomConfig.min}
                max={zoomConfig.max}
                step={zoomConfig.step}
                value={zoom}
                onChange={(e) => applyZoomValue(Number(e.target.value))}
              />
              <button
                type="button"
                className="vf-zoom-btn"
                aria-label="放大"
                disabled={zoom >= zoomConfig.max - 0.001}
                onClick={() => applyZoomValue(zoom + computeZoomStepDelta(zoomConfig))}
              >
                +
              </button>
              <button
                type="button"
                className="vf-zoom-badge tabular"
                title="点击重置缩放倍率"
                onClick={handleResetZoom}
              >
                {formatZoomLabel(zoom)}
              </button>
            </div>
          )}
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
              <span className="field-label">E2EE 加密密钥（桌面端开启加密时必填）</span>
              <div style={{ display: "flex", gap: 6 }}>
                <input type="text" className="field-input mono" placeholder="粘贴配对链接中的 k= 参数，或留空沿用已保存密钥" value={e2eeKey} onChange={(e) => setE2eeKey(e.target.value)} />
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
