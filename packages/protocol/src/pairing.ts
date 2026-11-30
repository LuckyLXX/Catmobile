export interface RemotePairingPayload {
  v: 1;
  deviceId: string;
  token: string;
  lanUrl?: string;
  relayUrl?: string;
  e2eeKey?: string;
  desktopName?: string;
}

type NodeBufferStatic = {
  from(input: Uint8Array | string, encoding?: string): Uint8Array & { toString(encoding: string): string };
};

function nodeBuffer(): NodeBufferStatic | undefined {
  return (globalThis as { Buffer?: NodeBufferStatic }).Buffer;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const buf = nodeBuffer();
  const b64 = typeof btoa === "function"
    ? btoa(binary)
    : buf
      ? buf.from(bytes).toString("base64")
      : (() => { throw new Error("Base64 encoder unavailable"); })();
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(input: string): Uint8Array {
  const normalized = input.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  if (typeof atob === "function") {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const buf = nodeBuffer();
  if (!buf) throw new Error("Base64 decoder unavailable");
  return new Uint8Array(buf.from(padded, "base64"));
}

function isValidWsUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "ws:" || u.protocol === "wss:";
  } catch {
    return false;
  }
}

export function encodePairingUri(payload: RemotePairingPayload): string {
  const params = new URLSearchParams();
  params.set("v", "1");
  params.set("d", payload.deviceId.trim());
  params.set("t", payload.token.trim());
  if (payload.lanUrl?.trim()) params.set("l", payload.lanUrl.trim());
  if (payload.relayUrl?.trim()) params.set("r", payload.relayUrl.trim());
  if (payload.e2eeKey?.trim()) params.set("k", payload.e2eeKey.trim());
  if (payload.desktopName?.trim()) params.set("n", payload.desktopName.trim());
  return `catmobile://pair?${params.toString()}`;
}

export function parsePairingUri(raw: string): RemotePairingPayload {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("配对内容为空");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("配对二维码格式无效");
  }
  if (url.protocol !== "catmobile:" || (url.hostname !== "pair" && url.pathname !== "//pair" && url.pathname !== "/pair")) {
    throw new Error("非 Catmobile 配对二维码");
  }
  const p = url.searchParams;
  const version = p.get("v");
  if (version !== "1") {
    throw new Error(`不支持的配对协议版本：${version ?? "未知"}`);
  }
  const deviceId = p.get("d")?.trim() ?? "";
  const token = p.get("t")?.trim() ?? "";
  if (!deviceId || !token) {
    throw new Error("配对二维码缺少 deviceId 或 token");
  }
  const lanUrl = p.get("l")?.trim() || undefined;
  const relayUrl = p.get("r")?.trim() || undefined;
  if (lanUrl && !isValidWsUrl(lanUrl)) {
    throw new Error("配对二维码中的局域网地址无效");
  }
  if (relayUrl && !isValidWsUrl(relayUrl)) {
    throw new Error("配对二维码中的中转地址无效");
  }
  if (!lanUrl && !relayUrl) {
    throw new Error("配对二维码至少需要一个局域网或中转地址");
  }
  const e2eeKey = p.get("k")?.trim() || undefined;
  if (e2eeKey) {
    const bytes = fromBase64Url(e2eeKey);
    if (bytes.length !== 32) {
      throw new Error("端到端加密密钥长度无效");
    }
  }
  const desktopName = p.get("n")?.trim() || undefined;
  return {
    v: 1,
    deviceId,
    token,
    ...(lanUrl ? { lanUrl } : {}),
    ...(relayUrl ? { relayUrl } : {}),
    ...(e2eeKey ? { e2eeKey } : {}),
    ...(desktopName ? { desktopName } : {})
  };
}
