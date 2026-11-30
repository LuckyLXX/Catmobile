import type { EncryptedEnvelope } from "./frames.js";
import { fromBase64Url, toBase64Url } from "./pairing.js";

function getCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== "function") {
    throw new Error("当前运行环境不支持 WebCrypto AES-GCM");
  }
  return c;
}

export function isWebCryptoAvailable(): boolean {
  const c = globalThis.crypto;
  return Boolean(c && c.subtle && typeof c.getRandomValues === "function");
}

export function generateE2eeKeyBase64Url(): string {
  const bytes = new Uint8Array(32);
  getCrypto().getRandomValues(bytes);
  return toBase64Url(bytes);
}

async function importAesKey(keyBase64Url: string, usage: KeyUsage[]): Promise<CryptoKey> {
  const raw = fromBase64Url(keyBase64Url);
  if (raw.length !== 32) {
    throw new Error("AES-256-GCM 密钥必须为 32 字节");
  }
  const subtle = getCrypto().subtle;
  return subtle.importKey("raw", raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, { name: "AES-GCM" }, false, usage);
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.v === 1 && v.enc === "aes-256-gcm" && typeof v.iv === "string" && typeof v.ct === "string";
}

export async function encryptEnvelope(plaintext: string, keyBase64Url: string): Promise<EncryptedEnvelope> {
  const cryptoApi = getCrypto();
  const key = await importAesKey(keyBase64Url, ["encrypt"]);
  const iv = new Uint8Array(12);
  cryptoApi.getRandomValues(iv);
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await cryptoApi.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    encoded as BufferSource
  );
  return {
    v: 1,
    enc: "aes-256-gcm",
    iv: toBase64Url(iv),
    ct: toBase64Url(new Uint8Array(cipherBuffer))
  };
}

export async function decryptEnvelope(envelope: EncryptedEnvelope, keyBase64Url: string): Promise<string> {
  const cryptoApi = getCrypto();
  const key = await importAesKey(keyBase64Url, ["decrypt"]);
  const iv = fromBase64Url(envelope.iv);
  const ct = fromBase64Url(envelope.ct);
  const plainBuffer = await cryptoApi.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    ct as BufferSource
  );
  return new TextDecoder().decode(plainBuffer);
}
