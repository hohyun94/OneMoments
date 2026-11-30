import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestContext, resetDatabase, type TestContext } from "./support/context.js";
import {
  createIdentity,
  decryptMessage,
  encryptMessage,
  type Identity,
} from "./support/crypto.js";
import { TestClient } from "./support/http.js";

interface Account {
  client: TestClient;
  identity: Identity;
  userId: string;
  deviceId: string;
  username: string;
}

interface ActiveDevice {
  id: string;
  userId: string;
  identityPublicKey: string;
  signingPublicKey: string;
}

let ctx: TestContext;

async function registerAccount(prefix: string): Promise<Account> {
  const client = new TestClient(ctx.baseUrl);
  const identity = createIdentity();
  const username = `${prefix}${randomUUID().slice(0, 8)}`;
  const response = await client.register(username, identity);
  expect(response.status).toBe(201);
  return {
    client,
    identity,
    userId: response.body.user.id,
    deviceId: response.body.device.id,
    username,
  };
}

async function createConversation(initiator: Account, peer: Account): Promise<string> {
  const response = await initiator.client.request("POST", "/api/conversations", {
    body: { peerUserId: peer.userId },
  });
  expect(response.status).toBe(201);
  return response.body.conversation.id;
}

async function activeDevices(
  client: TestClient,
  conversationId: string,
): Promise<ActiveDevice[]> {
  const response = await client.request(
    "GET",
    `/api/conversations/${conversationId}/devices`,
  );
  expect(response.status).toBe(200);
  return response.body.devices;
}

function recipients(devices: ActiveDevice[]) {
  return devices.map((device) => ({
    deviceId: device.id,
    identityPublicKey: device.identityPublicKey,
  }));
}

async function sendMessage(
  sender: Account,
  conversationId: string,
  devices: ActiveDevice[],
  clientMessageId: string,
  plaintext: string,
) {
  const payload = encryptMessage({
    conversationId,
    clientMessageId,
    plaintext,
    sender: sender.identity,
    recipients: recipients(devices),
  });
  return sender.client.request(
    "POST",
    `/api/conversations/${conversationId}/messages`,
    { body: payload },
  );
}

function b64(bytes: number): string {
  return randomBytes(bytes).toString("base64");
}

beforeAll(async () => {
  ctx = await createTestContext();
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await resetDatabase(ctx.db);
});

describe("encrypted direct messages", () => {
  it("relays ciphertext and lets only the recipient decrypt it", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);
    expect(devices).toHaveLength(2);

    const plaintext = "안녕하세요, OneMoments!";
    const sent = await sendMessage(alice, conversationId, devices, "msg-1", plaintext);
    expect(sent.status).toBe(201);
    expect(sent.body.created).toBe(true);
    expect(sent.body.message.key.deviceId).toBe(alice.deviceId);
    expect(sent.text.includes(plaintext)).toBe(false);

    const history = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    expect(history.status).toBe(200);
    expect(history.body.messages).toHaveLength(1);
    const message = history.body.messages[0];
    expect(message.key.deviceId).toBe(bob.deviceId);
    expect(
      decryptMessage({
        identity: bob.identity,
        senderSigningPublicKey: alice.identity.signing.publicKeyBase64,
        message,
      }),
    ).toBe(plaintext);
    expect(history.text.includes(plaintext)).toBe(false);

    const resent = await sendMessage(alice, conversationId, devices, "msg-1", plaintext);
    expect(resent.status).toBe(200);
    expect(resent.body.created).toBe(false);
    expect(resent.body.message.id).toBe(sent.body.message.id);

    const after = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    expect(after.body.messages).toHaveLength(1);
  });

  it("rejects a message that omits an active device", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);

    const incomplete = devices.filter((device) => device.id !== alice.deviceId);
    const response = await sendMessage(
      alice,
      conversationId,
      incomplete,
      "missing-self",
      "hello",
    );
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("DEVICE_SET_CHANGED");
    expect(response.body.error.details.devices).toHaveLength(2);
    expect(
      response.body.error.details.devices.map((device: ActiveDevice) => device.id).sort(),
    ).toEqual(devices.map((device) => device.id).sort());

    const correct = await sendMessage(alice, conversationId, devices, "complete", "hello");
    expect(correct.status).toBe(201);
  });

  it("toggles per-conversation notification mute", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const eve = await registerAccount("eve");
    const conversationId = await createConversation(alice, bob);

    const muted = await alice.client.request(
      "PUT",
      `/api/conversations/${conversationId}/notification`,
      { body: { muted: true } },
    );
    expect(muted.status).toBe(200);
    expect(muted.body.muted).toBe(true);

    const aliceList = await alice.client.request("GET", "/api/conversations");
    const aliceSummary = aliceList.body.conversations.find(
      (item: { id: string }) => item.id === conversationId,
    );
    expect(aliceSummary?.muted).toBe(true);

    const bobList = await bob.client.request("GET", "/api/conversations");
    const bobSummary = bobList.body.conversations.find(
      (item: { id: string }) => item.id === conversationId,
    );
    expect(bobSummary?.muted).toBe(false);

    const unmuted = await alice.client.request(
      "PUT",
      `/api/conversations/${conversationId}/notification`,
      { body: { muted: false } },
    );
    expect(unmuted.body.muted).toBe(false);

    const outsider = await eve.client.request(
      "PUT",
      `/api/conversations/${conversationId}/notification`,
      { body: { muted: true } },
    );
    expect(outsider.status).toBe(404);
  });
  it("tracks unread counts and marks messages read", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const eve = await registerAccount("eve");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);

    const sent = await sendMessage(alice, conversationId, devices, "unread-1", "안 읽은 메시지");
    expect(sent.status).toBe(201);

    const bobList = await bob.client.request("GET", "/api/conversations");
    const bobSummary = bobList.body.conversations.find(
      (item: { id: string }) => item.id === conversationId,
    );
    expect(bobSummary?.unreadCount).toBe(1);

    const aliceList = await alice.client.request("GET", "/api/conversations");
    const aliceSummary = aliceList.body.conversations.find(
      (item: { id: string }) => item.id === conversationId,
    );
    expect(aliceSummary?.unreadCount).toBe(0);

    const historyResponse = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    const latest = historyResponse.body.messages[0];
    if (!latest) throw new Error("missing message");
    const read = await bob.client.request(
      "PUT",
      `/api/conversations/${conversationId}/read`,
      { body: { messageId: latest.id } },
    );
    expect(read.status).toBe(200);

    const receipts = await alice.client.request(
      "GET",
      `/api/conversations/${conversationId}/reads`,
    );
    expect(receipts.status).toBe(200);
    expect(receipts.body.reads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: bob.userId,
          lastReadMessageId: latest.id,
        }),
      ]),
    );
    expect(
      Date.parse(receipts.body.reads[0].readAt),
    ).toBeGreaterThanOrEqual(Date.parse(latest.createdAt));

    const afterRead = await bob.client.request("GET", "/api/conversations");
    expect(
      afterRead.body.conversations.find(
        (item: { id: string }) => item.id === conversationId,
      )?.unreadCount,
    ).toBe(0);

    await sendMessage(alice, conversationId, devices, "unread-2", "두 번째");
    const again = await bob.client.request("GET", "/api/conversations");
    expect(
      again.body.conversations.find(
        (item: { id: string }) => item.id === conversationId,
      )?.unreadCount,
    ).toBe(1);

    const invalid = await bob.client.request(
      "PUT",
      `/api/conversations/${conversationId}/read`,
      { body: { messageId: randomUUID() } },
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("INVALID_MESSAGE");

    const outsider = await eve.client.request(
      "PUT",
      `/api/conversations/${conversationId}/read`,
      { body: { messageId: latest.id } },
    );
    expect(outsider.status).toBe(404);
  });

  it("stores sender-key messages with optional distribution envelopes", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const carol = await registerAccount("carol");
    const created = await alice.client.request("POST", "/api/conversations", {
      body: {
        kind: "group",
        name: "sender key",
        memberUserIds: [bob.userId, carol.userId],
      },
    });
    expect(created.status).toBe(201);
    const conversationId = created.body.conversation.id as string;
    const devices = await activeDevices(alice.client, conversationId);
    const base = encryptMessage({
      conversationId,
      clientMessageId: "sk-1",
      plaintext: "sender key message",
      sender: alice.identity,
      recipients: recipients(devices),
    });
    const bobDevice = devices.find((device) => device.userId === bob.userId);
    if (!bobDevice) throw new Error("missing bob device");
    const distributionCiphertext = b64(64);
    const distributionNonce = b64(12);

    const noEnvelopes = await alice.client.request(
      "POST",
      `/api/conversations/${conversationId}/messages`,
      {
        body: {
          clientMessageId: "sk-1",
          ciphertext: base.ciphertext,
          nonce: base.nonce,
          signature: base.signature,
          keys: [],
          senderKeyId: randomUUID(),
          senderKeyIteration: 0,
        },
      },
    );
    expect(noEnvelopes.status).toBe(201);
    expect(noEnvelopes.body.message.senderKeyId).toBeTruthy();

    const history = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    expect(history.status).toBe(200);
    expect(history.body.messages[0]).toMatchObject({
      clientMessageId: "sk-1",
      key: null,
    });

    const distribution = await alice.client.request(
      "POST",
      `/api/conversations/${conversationId}/messages`,
      {
        body: {
          clientMessageId: "sk-2",
          ciphertext: base.ciphertext,
          nonce: base.nonce,
          signature: base.signature,
          keys: [
            {
              deviceId: bobDevice.id,
              ephemeralPublicKey: b64(32),
              wrappedKey: b64(48),
              wrapNonce: b64(12),
              distributionCiphertext,
              distributionNonce,
              version: 1,
            },
          ],
          senderKeyId: randomUUID(),
          senderKeyIteration: 0,
        },
      },
    );
    expect(distribution.status).toBe(201);
    const bobHistory = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    expect(
      bobHistory.body.messages.find(
        (message: { clientMessageId: string }) => message.clientMessageId === "sk-2",
      ).key.distribution,
    ).toEqual({ ciphertext: distributionCiphertext, nonce: distributionNonce });

    const pairwiseWithDistribution = await alice.client.request(
      "POST",
      `/api/conversations/${conversationId}/messages`,
      {
        body: {
          ...base,
          clientMessageId: "pairwise-distribution",
          keys: [
            {
              deviceId: bobDevice.id,
              ephemeralPublicKey: b64(32),
              wrappedKey: b64(48),
              wrapNonce: b64(12),
              distributionCiphertext: b64(64),
              distributionNonce: b64(12),
              version: 1,
            },
          ],
        },
      },
    );
    expect(pairwiseWithDistribution.status).toBe(400);
  });
  it("hides conversations and keys from non-participants", async () => {


    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const carol = await registerAccount("carol");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);
    await sendMessage(alice, conversationId, devices, "msg-1", "secret");

    const read = await carol.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    expect(read.status).toBe(404);
    expect(read.body.error.code).toBe("CONVERSATION_NOT_FOUND");

    const write = await carol.client.request(
      "POST",
      `/api/conversations/${conversationId}/messages`,
      {
        body: encryptMessage({
          conversationId,
          clientMessageId: "intruder",
          plaintext: "not allowed",
          sender: carol.identity,
          recipients: recipients(devices),
        }),
      },
    );
    expect(write.status).toBe(404);

    const devicesRead = await carol.client.request(
      "GET",
      `/api/conversations/${conversationId}/devices`,
    );
    expect(devicesRead.status).toBe(404);

    const self = await alice.client.request("POST", "/api/conversations", {
      body: { peerUserId: alice.userId },
    });
    expect(self.status).toBe(400);
    expect(self.body.error.code).toBe("CANNOT_MESSAGE_SELF");
  });

  it("pageinates message history newest-first", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);

    for (let index = 0; index < 3; index += 1) {
      const sent = await sendMessage(
        alice,
        conversationId,
        devices,
        `page-${index}`,
        `message-${index}`,
      );
      expect(sent.status).toBe(201);
    }

    const firstPage = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages?limit=2`,
    );
    expect(firstPage.body.messages).toHaveLength(2);
    expect(firstPage.body.nextCursor).toBe(firstPage.body.messages[1].id);

    const secondPage = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages?limit=2&before=${firstPage.body.nextCursor}`,
    );
    expect(secondPage.body.messages).toHaveLength(1);
    expect(secondPage.body.nextCursor).toBeNull();
  });

  it("supports multiple devices and isolates history per device", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);
    expect(devices).toHaveLength(2);

    const before = await sendMessage(alice, conversationId, devices, "before", "before device");
    expect(before.status).toBe(201);

    const laptopIdentity = createIdentity();
    const added = await bob.client.addDevice("laptop", laptopIdentity);
    expect(added.status).toBe(201);
    const laptopDeviceId = added.body.device.id as string;

    const devicesAfter = await activeDevices(alice.client, conversationId);
    expect(devicesAfter).toHaveLength(3);

    // 새 기기를 모르는 상태의 봉투는 거절된다.
    const stale = await sendMessage(alice, conversationId, devices, "after-stale", "stale");
    expect(stale.status).toBe(409);

    const after = await sendMessage(
      alice,
      conversationId,
      devicesAfter,
      "after",
      "after device",
    );
    expect(after.status).toBe(201);

    const laptopClient = new TestClient(ctx.baseUrl);
    const laptopLogin = await laptopClient.request("POST", "/api/auth/login", {
      body: {
        username: bob.username,
        password: "password-12345",
        deviceId: laptopDeviceId,
      },
    });
    expect(laptopLogin.status).toBe(200);

    const laptopHistory = await laptopClient.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    // 새 기기는 과거 메시지를 복호화할 수 없지만, 메타데이터는 받아
    // "이 기기에서 읽을 수 없음"으로 표시할 수 있다.
    expect(laptopHistory.body.messages).toHaveLength(2);
    expect(laptopHistory.body.messages[0].key).not.toBeNull();
    expect(laptopHistory.body.messages[1].key).toBeNull();
    expect(
      decryptMessage({
        identity: laptopIdentity,
        senderSigningPublicKey: alice.identity.signing.publicKeyBase64,
        message: laptopHistory.body.messages[0],
      }),
    ).toBe("after device");

    const bobHistory = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    expect(bobHistory.body.messages).toHaveLength(2);
    expect(
      decryptMessage({
        identity: bob.identity,
        senderSigningPublicKey: alice.identity.signing.publicKeyBase64,
        message: bobHistory.body.messages[0],
      }),
    ).toBe("after device");
  });

  it("hides a conversation for one user only", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);
    await sendMessage(alice, conversationId, devices, "msg-1", "hello");

    const hidden = await alice.client.request(
      "DELETE",
      `/api/conversations/${conversationId}`,
    );
    expect(hidden.status).toBe(204);

    const aliceList = await alice.client.request("GET", "/api/conversations");
    expect(aliceList.body.conversations).toHaveLength(0);
    const bobList = await bob.client.request("GET", "/api/conversations");
    expect(bobList.body.conversations).toHaveLength(1);

    // 같은 상대와 다시 시작하면 기존 대화가 다시 보인다.
    const again = await alice.client.request("POST", "/api/conversations", {
      body: { peerUserId: bob.userId },
    });
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(false);
    expect(again.body.conversation.id).toBe(conversationId);
    const relisted = await alice.client.request("GET", "/api/conversations");
    expect(relisted.body.conversations).toHaveLength(1);
  });

  it("rejects malformed envelopes before storage", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);

    const valid = encryptMessage({
      conversationId,
      clientMessageId: "valid",
      plaintext: "hello",
      sender: alice.identity,
      recipients: recipients(devices),
    });
    const post = (body: unknown) =>
      alice.client.request("POST", `/api/conversations/${conversationId}/messages`, {
        body,
      });

    const oversized = await post({
      ...valid,
      clientMessageId: "oversized",
      ciphertext: randomBytes(20_000).toString("base64"),
    });
    expect(oversized.status).toBe(413);

    expect((await post({ ...valid, clientMessageId: "bad-nonce", nonce: b64(8) })).status).toBe(400);
    expect(
      (await post({ ...valid, clientMessageId: "bad-sig", signature: b64(32) })).status,
    ).toBe(400);

    const duplicateKey = valid.keys[0];
    if (!duplicateKey) throw new Error("missing key");
    const duplicate = await post({
      ...valid,
      clientMessageId: "duplicate",
      keys: [duplicateKey, duplicateKey],
    });
    expect(duplicate.status).toBe(400);
    expect(duplicate.body.error.code).toBe("DUPLICATE_DEVICE_KEY");

    const version = await post({
      ...valid,
      clientMessageId: "version",
      keys: valid.keys.map((key) => ({ ...key, version: 3 })),
    });
    expect(version.status).toBe(400);
    expect(version.body.error.code).toBe("UNSUPPORTED_ENVELOPE_VERSION");

    const ratchetWithoutHeader = await post({
      ...valid,
      clientMessageId: "ratchet-without-header",
      keys: valid.keys.map((key) => ({ ...key, version: 2 })),
    });
    expect(ratchetWithoutHeader.status).toBe(400);
    expect(ratchetWithoutHeader.body.error.code).toBe("INVALID_ENVELOPE");

    const history = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    expect(history.body.messages).toHaveLength(0);
  });
});

describe("operational endpoints", () => {
  it("serves health checks and safe error shapes", async () => {
    const health = await new TestClient(ctx.baseUrl).request("GET", "/healthz");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: "ok", service: "onemoments" });

    const ready = await new TestClient(ctx.baseUrl).request("GET", "/readyz");
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe("ready");

    const invalidJson = await new TestClient(ctx.baseUrl).request(
      "POST",
      "/api/auth/login",
      { rawBody: "{oops" },
    );
    expect(invalidJson.status).toBe(400);
    expect(invalidJson.body.error.code).toBe("INVALID_JSON");

    const unauthorized = await new TestClient(ctx.baseUrl).request(
      "GET",
      "/api/conversations",
    );
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body.error.code).toBe("UNAUTHORIZED");

    const missing = await new TestClient(ctx.baseUrl).request("GET", "/api/nope");
    expect(missing.status).toBe(404);

    const metricsDenied = await new TestClient(ctx.baseUrl).request("GET", "/metrics");
    expect(metricsDenied.status).toBe(401);

    const metrics = await new TestClient(ctx.baseUrl).request("GET", "/metrics", {
      headers: { authorization: `Bearer ${ctx.config.metricsToken}` },
    });
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain("onemoments_messages_total");
    expect(metrics.text).toContain("onemoments_ws_connections");
    expect(metrics.text).toContain("onemoments_db_ready 1");
  });
});
