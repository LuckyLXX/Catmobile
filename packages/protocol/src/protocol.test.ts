import { describe, expect, it } from "vitest";
import {
  applyRemoteSessionPatch,
  decryptEnvelope,
  encodePairingUri,
  encryptEnvelope,
  generateE2eeKeyBase64Url,
  isEncryptedEnvelope,
  parsePairingUri,
  type RemoteSessionSnapshot
} from "./index.js";

describe("pairing URI", () => {
  it("encodes and parses full pairing payload", () => {
    const key = generateE2eeKeyBase64Url();
    const uri = encodePairingUri({
      v: 1,
      deviceId: "desktop-win11",
      token: "tok_abc123",
      lanUrl: "ws://192.168.1.24:18765",
      relayUrl: "wss://relay.example.com/ws",
      e2eeKey: key,
      desktopName: "Workstation-Win11"
    });
    expect(uri.startsWith("catmobile://pair?")).toBe(true);
    const parsed = parsePairingUri(uri);
    expect(parsed).toEqual({
      v: 1,
      deviceId: "desktop-win11",
      token: "tok_abc123",
      lanUrl: "ws://192.168.1.24:18765",
      relayUrl: "wss://relay.example.com/ws",
      e2eeKey: key,
      desktopName: "Workstation-Win11"
    });
  });

  it("rejects malformed or missing endpoint URIs", () => {
    expect(() => parsePairingUri("https://example.com")).toThrow();
    expect(() => parsePairingUri("catmobile://pair?v=1&d=abc&t=tok")).toThrow();
    expect(() => parsePairingUri("catmobile://pair?v=2&d=abc&t=tok&l=ws://127.0.0.1:8080")).toThrow();
  });
});

describe("applyRemoteSessionPatch", () => {
  const base: RemoteSessionSnapshot = {
    revision: 1,
    sessionId: "s1",
    thinkingLevel: "high",
    busy: true,
    status: "正在生成",
    messages: [
      { id: "m1", role: "user", timestamp: 1, blocks: [{ type: "text", text: "hi" }] },
      { id: "m2", role: "assistant", timestamp: 2, blocks: [{ type: "text", text: "he" }], streaming: true }
    ],
    executions: [{ id: "e1", name: "bash", status: "running" }],
    queuedMessages: []
  };

  it("applies tail replaceFrom and tool upsert", () => {
    const next = applyRemoteSessionPatch(base, {
      sessionId: "s1",
      baseRevision: 1,
      revision: 2,
      snapshot: { busy: false, status: "完成" },
      messages: {
        replaceFrom: 1,
        items: [{ id: "m2", role: "assistant", timestamp: 2, blocks: [{ type: "text", text: "hello" }], streaming: false }]
      },
      executions: {
        upsert: [{ id: "e1", name: "bash", status: "done", output: "ok" }]
      }
    });
    expect(next).toBeDefined();
    expect(next?.revision).toBe(2);
    expect(next?.busy).toBe(false);
    expect(next?.messages[1]?.blocks[0]).toEqual({ type: "text", text: "hello" });
    expect(next?.executions[0]?.status).toBe("done");
  });

  it("rejects baseRevision mismatch or out-of-range replaceFrom", () => {
    expect(
      applyRemoteSessionPatch(base, {
        sessionId: "s1",
        baseRevision: 99,
        revision: 100,
        snapshot: {}
      })
    ).toBeUndefined();
    expect(
      applyRemoteSessionPatch(base, {
        sessionId: "s1",
        baseRevision: 1,
        revision: 2,
        snapshot: {},
        messages: { replaceFrom: 10, items: [] }
      })
    ).toBeUndefined();
  });
});

describe("E2EE AES-256-GCM envelope", () => {
  it("encrypts, decrypts, and rejects tampered ciphertext", async () => {
    const key = generateE2eeKeyBase64Url();
    const env = await encryptEnvelope(JSON.stringify({ hello: "catmobile" }), key);
    expect(isEncryptedEnvelope(env)).toBe(true);
    const plain = await decryptEnvelope(env, key);
    expect(JSON.parse(plain)).toEqual({ hello: "catmobile" });

    const tampered = { ...env, ct: env.ct.slice(0, -2) + "AA" };
    await expect(decryptEnvelope(tampered, key)).rejects.toThrow();
  });
});
