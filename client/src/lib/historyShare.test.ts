import { afterEach, describe, expect, it, vi } from "vitest";

import { createIdentityWithBackend, decryptMessage, encryptMessage } from "./crypto/index.ts";
import { shareConversationHistory } from "./historyShare.ts";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("history sharing client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("re-wraps gap keys for the other device and uploads envelopes", async () => {
    const alice = await createIdentityWithBackend("noble");
    const bobIdentity = await createIdentityWithBackend("noble");
    // 이 기기는 로그인된 상태(StoredIdentity)로 취급한다.
    const bob = { ...bobIdentity, username: "bob", deviceId: "device-bob" };
    const laptop = await createIdentityWithBackend("noble");
    const conversationId = crypto.randomUUID();
    const clientMessageId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const laptopDeviceId = "device-laptop";

    const payload = await encryptMessage({
      identity: alice,
      conversationId,
      clientMessageId,
      plaintext: "과거 이력",
      recipients: [
        { deviceId: bob.deviceId, identityPublicKey: bob.identityPublicKey },
        { deviceId: laptopDeviceId, identityPublicKey: laptop.identityPublicKey },
      ],
    });
    const bobKey = payload.keys.find((key) => key.deviceId === bob.deviceId);
    expect(bobKey).toBeDefined();

    const posted: Array<{ envelopes: Array<{ deviceId: string }> }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url.includes("/history-gaps")) {
        return jsonResponse({
          gaps: [
            {
              message: {
                id: messageId,
                conversationId,
                clientMessageId,
                ciphertext: payload.ciphertext,
                nonce: payload.nonce,
                signature: payload.signature,
                senderDeviceId: alice.deviceId,
                senderSigningPublicKey: alice.signingPublicKey,
                senderKeyId: null,
                senderKeyIteration: null,
                key: bobKey,
              },
              missingDevices: [
                { id: laptopDeviceId, identityPublicKey: laptop.identityPublicKey },
              ],
            },
          ],
          nextCursor: null,
        });
      }
      if (method === "POST" && url.includes("/device-keys")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        posted.push(body);
        return jsonResponse({ addedDeviceIds: [laptopDeviceId] });
      }
      return jsonResponse({ error: { code: "NOT_FOUND" } }, 404);
    });

    const shared = await shareConversationHistory({ identity: bob, conversationId });
    expect(shared).toBe(1);
    expect(posted).toHaveLength(1);
    const envelope = posted[0]?.envelopes[0];
    expect(envelope?.deviceId).toBe(laptopDeviceId);

    // 올린 봉투로 새 기기가 실제로 복호화한다.
    const plaintext = await decryptMessage({
      identity: laptop,
      message: {
        id: messageId,
        conversationId,
        clientMessageId,
        ciphertext: payload.ciphertext,
        nonce: payload.nonce,
        signature: payload.signature,
        senderDeviceId: alice.deviceId,
        senderSigningPublicKey: alice.signingPublicKey,
        senderKeyId: null,
        senderKeyIteration: null,
        key: { deviceId: laptopDeviceId, ...(envelope as object) } as never,
      },
    });
    expect(plaintext).toBe("과거 이력");
  });

  it("stops when there is nothing to share", async () => {
    const bobIdentity = await createIdentityWithBackend("noble");
    const bob = { ...bobIdentity, username: "bob", deviceId: "device-bob" };
    vi.stubGlobal("fetch", async () =>
      jsonResponse({ gaps: [], nextCursor: null }),
    );
    expect(
      await shareConversationHistory({ identity: bob, conversationId: crypto.randomUUID() }),
    ).toBe(0);
  });
});
