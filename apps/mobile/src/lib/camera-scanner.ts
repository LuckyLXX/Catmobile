export interface CameraDeviceCandidate {
  deviceId: string;
  label: string;
  score: number;
  isBack: boolean;
}

export interface ZoomConfig {
  mode: "hardware" | "digital";
  min: number;
  max: number;
  step: number;
  defaultZoom: number;
}

export interface ExtendedMediaTrackCapabilities extends MediaTrackCapabilities {
  zoom?: {
    min?: number;
    max?: number;
    step?: number;
  };
  focusMode?: string[];
}

export interface ExtendedMediaTrackSettings extends MediaTrackSettings {
  zoom?: number;
  focusMode?: string;
}

export interface ExtendedMediaTrackConstraintSet extends MediaTrackConstraintSet {
  zoom?: number;
  focusMode?: string;
}

export interface DecodeCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dw: number;
  dh: number;
}

const FRONT_RE = /\b(front|user|selfie|facetime)\b|前置|自拍/i;
const BACK_RE = /\b(back|rear|environment)\b|后置/i;
const TELEPHOTO_RE = /\b(tele|telephoto|periscope|zoom)\b|长焦|潜望/i;
const AUX_LENS_RE = /\b(macro|depth|tof|ir|infrared|mono|monochrome|bokeh)\b|微距|景深|黑白/i;
const ULTRA_WIDE_RE = /\b(ultra[\s-]?wide)\b|超广角/i;
const PRIMARY_INDEX_RE = /\bcamera2?\s*0\b|\b0\s*,\s*facing\s+back\b/i;
const PRIMARY_NAME_RE = /\b(triple|dual[\s-]?wide|main|primary)\b|主摄/i;
const WIDE_RE = /\bwide\b|广角/i;

export function isFrontCameraLabel(label: string): boolean {
  return FRONT_RE.test(label);
}

export function isBackCameraLabel(label: string): boolean {
  return BACK_RE.test(label);
}

export function scoreBackCamera(label: string, index: number): number {
  let score = 0;
  const isFront = isFrontCameraLabel(label);
  const isBack = isBackCameraLabel(label);

  if (isBack) {
    score += 100;
  } else if (isFront) {
    score -= 200;
  }

  if (TELEPHOTO_RE.test(label)) {
    score -= 80;
  }

  if (AUX_LENS_RE.test(label)) {
    score -= 70;
  }

  const isUltraWide = ULTRA_WIDE_RE.test(label);
  if (isUltraWide) {
    score -= 15;
  }

  if (!isFront) {
    if (PRIMARY_INDEX_RE.test(label)) {
      score += 50;
    }
    if (PRIMARY_NAME_RE.test(label)) {
      score += 40;
    }
    if (!isUltraWide && WIDE_RE.test(label)) {
      score += 25;
    }
  }

  score -= index * 0.5;
  return score;
}

export function rankCameras(
  devices: ReadonlyArray<Pick<MediaDeviceInfo, "deviceId" | "kind" | "label">>
): CameraDeviceCandidate[] {
  return devices
    .filter((d) => d.kind === "videoinput" && Boolean(d.deviceId))
    .map((d, index) => {
      const label = d.label || "";
      const isBack = isBackCameraLabel(label) || (!isFrontCameraLabel(label) && label.length === 0);
      return {
        deviceId: d.deviceId,
        label,
        score: scoreBackCamera(label, index),
        isBack
      };
    })
    .sort((a, b) => b.score - a.score);
}

export function shouldSwitchToPreferredCamera(
  currentDeviceId: string | undefined,
  ranked: ReadonlyArray<CameraDeviceCandidate>
): CameraDeviceCandidate | null {
  if (ranked.length < 2) return null;
  const best = ranked[0];
  if (!best || !best.deviceId || best.deviceId === currentDeviceId) return null;

  const current = currentDeviceId
    ? ranked.find((c) => c.deviceId === currentDeviceId)
    : undefined;

  if (!current) {
    return best.isBack && best.score >= 120 ? best : null;
  }

  return best.score - current.score >= 20 ? best : null;
}

export function clampZoom(value: number, min: number, max: number): number {
  const clamped = Math.min(max, Math.max(min, value));
  return Math.round(clamped * 100) / 100;
}

export function resolveZoomConfig(
  capabilities?: ExtendedMediaTrackCapabilities | null
): ZoomConfig {
  const zoomCap = capabilities?.zoom;
  if (
    zoomCap &&
    typeof zoomCap.min === "number" &&
    typeof zoomCap.max === "number" &&
    Number.isFinite(zoomCap.min) &&
    Number.isFinite(zoomCap.max) &&
    zoomCap.max > zoomCap.min
  ) {
    const rawStep = zoomCap.step;
    const step =
      typeof rawStep === "number" && Number.isFinite(rawStep) && rawStep > 0
        ? Math.max(0.05, Math.min(rawStep, 0.5))
        : 0.1;
    const defaultZoom = clampZoom(1, zoomCap.min, zoomCap.max);
    return {
      mode: "hardware",
      min: clampZoom(zoomCap.min, zoomCap.min, zoomCap.max),
      max: clampZoom(zoomCap.max, zoomCap.min, zoomCap.max),
      step,
      defaultZoom
    };
  }

  return {
    mode: "digital",
    min: 1,
    max: 4,
    step: 0.1,
    defaultZoom: 1
  };
}

export function computePinchZoom(
  startZoom: number,
  startDistance: number,
  currentDistance: number,
  min: number,
  max: number
): number {
  if (
    !Number.isFinite(startDistance) ||
    !Number.isFinite(currentDistance) ||
    startDistance <= 0 ||
    currentDistance <= 0
  ) {
    return clampZoom(startZoom, min, max);
  }
  return clampZoom(startZoom * (currentDistance / startDistance), min, max);
}

export function computeZoomStepDelta(config: ZoomConfig): number {
  const span = config.max - config.min;
  if (span <= 2) return Math.max(config.step, 0.2);
  if (span <= 5) return Math.max(config.step, 0.5);
  return Math.max(config.step, 0.5);
}

export function computeViewfinderAspectRatio(videoWidth: number, videoHeight: number): number {
  if (!Number.isFinite(videoWidth) || !Number.isFinite(videoHeight) || videoWidth <= 0 || videoHeight <= 0) {
    return 0.75;
  }
  const ratio = videoWidth / videoHeight;
  return Math.min(1.5, Math.max(0.62, Math.round(ratio * 1000) / 1000));
}

export function computeDecodeCrop(
  videoWidth: number,
  videoHeight: number,
  digitalZoom: number,
  maxDimension = 720
): DecodeCropRect {
  const effectiveZoom = Number.isFinite(digitalZoom) && digitalZoom > 1 ? digitalZoom : 1;
  const sw = Math.max(1, Math.round(videoWidth / effectiveZoom));
  const sh = Math.max(1, Math.round(videoHeight / effectiveZoom));
  const sx = Math.max(0, Math.floor((videoWidth - sw) / 2));
  const sy = Math.max(0, Math.floor((videoHeight - sh) / 2));

  const longEdge = Math.max(sw, sh);
  const scale = longEdge > maxDimension ? maxDimension / longEdge : 1;
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));

  return { sx, sy, sw, sh, dw, dh };
}

export function formatZoomLabel(zoom: number): string {
  return `${zoom.toFixed(1)}x`;
}

export function formatCameraShortLabel(
  camera: CameraDeviceCandidate | undefined,
  index: number,
  total: number
): string {
  const label = camera?.label ?? "";
  let role = `镜头 ${index + 1}`;
  if (isFrontCameraLabel(label)) {
    role = "前置";
  } else if (ULTRA_WIDE_RE.test(label)) {
    role = "超广角";
  } else if (TELEPHOTO_RE.test(label)) {
    role = "长焦";
  } else if (AUX_LENS_RE.test(label)) {
    role = "微距";
  } else if (PRIMARY_INDEX_RE.test(label) || PRIMARY_NAME_RE.test(label) || WIDE_RE.test(label)) {
    role = "主摄";
  }
  return total > 1 ? `${role} ${index + 1}/${total}` : role;
}
