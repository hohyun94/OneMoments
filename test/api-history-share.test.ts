import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestContext, resetDatabase, type TestContext } from "./support/context.js";
import {
  createIdentity,
  decryptMessage,
  encryptMessageWithKey,
  wrapContentKeyForDevice,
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

interface MessageViewLike {
  id: string;
  clientMessageId: string;
  conversationId: string;
  ciphertext: string;
  nonce: string;
  signature: string;
  senderSigningPublicKey: string;
  key: {
    deviceId: string;
    ephemeralPublicKey: string;
    wrappedKey: string;
    wrapNonce: string;
  } | null;
}

interface GapView {
  message: MessageViewLike & { clientMessageId: string };
  missingDevices: Array<{ id: string; identityPublicKey: string }>;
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

/** 보낸 메시지와 그 콘텐츠 키(테스트에서만 노출)를 돌려준다. */
async function sendMessageWithKey(
  sender: Account,
  conversationId: string,
  devices: ActiveDevice[],
  clientMessageId: string,
  plaintext: string,
  options: { viewOnce?: boolean } = {},
) {
  const payload = encryptMessageWithKey({
    conversationId,
    clientMessageId,
    plaintext,
    sender: sender.identity,
    recipients: devices.map((device) => ({
      deviceId: device.id,
      identityPublicKey: device.identityPublicKey,
    })),
  });
  const { contentKeyBase64, ...body } = payload;
  const response = await sender.client.request(
    "POST",
    `/api/conversations/${conversationId}/messages`,
    {
      body: {
        ...body,
        ...(options.viewOnce ? { viewOnce: true } : {}),
      },
    },
  );
  return { response, contentKeyBase64 };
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

describe("history sharing across devices", () => {
  it("is off by default and can be toggled with CSRF", async () => {
    const alice = await registerAccount("alice");

    const me = await alice.client.request("GET", "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.historySharingEnabled).toBe(false);

    const noCsrf = await alice.client.request("PUT", "/api/auth/history-sharing", {
      body: { enabled: true },
      csrf: false,
    });
    expect(noCsrf.status).toBe(403);

    const toggled = await alice.client.request("PUT", "/api/auth/history-sharing", {
      body: { enabled: true },
    });
    expect(toggled.status).toBe(200);
    expect(toggled.body.historySharingEnabled).toBe(true);

    const meAfter = await alice.client.request("GET", "/api/auth/me");
    expect(meAfter.body.historySharingEnabled).toBe(true);
  });

  it("shares full history (peer messages too) with a new device", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);
    expect(devices).toHaveLength(2);

    const fromAlice = await sendMessageWithKey(
      alice,
      conversationId,
      devices,
      "before-a",
      "from alice",
    );
    expect(fromAlice.response.status).toBe(201);
    const fromBob = await sendMessageWithKey(
      bob,
      conversationId,
      devices,
      "before-b",
      "from bob",
    );
    expect(fromBob.response.status).toBe(201);

    // bob 이 새 기기(랩탑)를 추가한다. 그 전 메시지는 봉투가 없다.
    const laptopIdentity = createIdentity();
    const added = await bob.client.addDevice("laptop", laptopIdentity);
    expect(added.status).toBe(201);
    const laptopDeviceId = added.body.device.id as string;

    const laptopClient = new TestClient(ctx.baseUrl);
    const laptopLogin = await laptopClient.request("POST", "/api/auth/login", {
      body: {
        username: bob.username,
        password: "password-12345",
        deviceId: laptopDeviceId,
      },
    });
    expect(laptopLogin.status).toBe(200);

    const before = await laptopClient.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    const beforeMessages = before.body.messages as MessageViewLike[];
    expect(beforeMessages).toHaveLength(2);
    expect(beforeMessages.every((message) => message.key === null)).toBe(true);

    // 옵션이 꺼져 있으면 갭 조회도 거절된다.
    const disabled = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/history-gaps`,
    );
    expect(disabled.status).toBe(403);
    expect(disabled.body.error.code).toBe("HISTORY_SHARING_DISABLED");

    const toggled = await bob.client.request("PUT", "/api/auth/history-sharing", {
      body: { enabled: true },
    });
    expect(toggled.status).toBe(200);

    // bob 의 원래 기기가 공유할 메시지를 찾는다(상대 alice 메시지 포함).
    const gaps = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/history-gaps`,
    );
    expect(gaps.status).toBe(200);
    const gapList = gaps.body.gaps as GapView[];
    expect(gapList).toHaveLength(2);

    const byClientId = new Map(gapList.map((gap) => [gap.message.clientMessageId, gap]));
    const laptopDevice = byClientId.get("before-a")?.missingDevices[0];
    expect(laptopDevice?.id).toBe(laptopDeviceId);
    expect(laptopDevice?.identityPublicKey).toBe(
      laptopIdentity.identity.publicKeyBase64,
    );

    // 콘텐츠 키를 랩탑 공개키로 다시 포장해 올린다.
    for (const [clientMessageId, source] of [
      ["before-a", fromAlice],
      ["before-b", fromBob],
    ] as const) {
      const gap = byClientId.get(clientMessageId);
      expect(gap).toBeTruthy();
      const envelope = wrapContentKeyForDevice({
        targetIdentityPublicKey: laptopIdentity.identity.publicKeyBase64,
        contentKeyBase64: source.contentKeyBase64,
      });
      const shared = await bob.client.request(
        "POST",
        `/api/conversations/${conversationId}/messages/${gap!.message.id}/device-keys`,
        {
          body: {
            envelopes: [{ deviceId: laptopDeviceId, ...envelope }],
          },
        },
      );
      expect(shared.status).toBe(201);
      expect(shared.body.addedDeviceIds).toEqual([laptopDeviceId]);
    }

    // 이제 랩탑이 전체 이력(상대 메시지 포함)을 복호화한다.
    const after = await laptopClient.request(
      "GET",
      `/api/conversations/${conversationId}/messages`,
    );
    const afterMessages = after.body.messages as MessageViewLike[];
    const plaintexts = afterMessages.map((message) => {
      expect(message.key).not.toBeNull();
      return decryptMessage({
        identity: laptopIdentity,
        senderSigningPublicKey: message.senderSigningPublicKey,
        message: message as never,
      });
    });
    expect(plaintexts.sort()).toEqual(["from alice", "from bob"]);

    // 더 공유할 메시지가 없다.
    const remaining = await bob.client.request(
      "GET",
      `/api/conversations/${conversationId}/history-gaps`,
    );
    expect(remaining.body.gaps).toHaveLength(0);
  });


  it("only targets my own active devices and skips view-once messages", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const devices = await activeDevices(alice.client, conversationId);

    const sent = await sendMessageWithKey(
      alice,
      conversationId,
      devices,
      "share-1",
      "hello",
    );
    expect(sent.response.status).toBe(201);
    const messageId = sent.response.body.message.id as string;
    const bobDeviceId = devices.find((device) => device.userId === bob.userId)?.id;
    expect(bobDeviceId).toBeTruthy();

    const toggled = await alice.client.request("PUT", "/api/auth/history-sharing", {
      body: { enabled: true },
    });
    expect(toggled.status).toBe(200);

    const laptopIdentity = createIdentity();
    const added = await alice.client.addDevice("laptop", laptopIdentity);
    expect(added.status).toBe(201);
    const laptopDeviceId = added.body.device.id as string;

    const envelope = wrapContentKeyForDevice({
      targetIdentityPublicKey: laptopIdentity.identity.publicKeyBase64,
      contentKeyBase64: sent.contentKeyBase64,
    });

    // 다른 사용자의 기기로는 공유할 수 없다.
    const foreign = await alice.client.request(
      "POST",
      `/api/conversations/${conversationId}/messages/${messageId}/device-keys`,
      {
        body: {
          envelopes: [{ deviceId: bobDeviceId, ...envelope }],
        },
      },
    );
    expect(foreign.status).toBe(403);
    expect(foreign.body.error.code).toBe("INVALID_TARGET_DEVICE");

    // 내 기기에는 추가되고, 같은 봉투를 다시 올리면 추가되지 않는다(멱등).
    const first = await alice.client.request(
      "POST",
      `/api/conversations/${conversationId}/messages/${messageId}/device-keys`,
      {
        body: {
          envelopes: [{ deviceId: laptopDeviceId, ...envelope }],
        },
      },
    );
    expect(first.status).toBe(201);
    expect(first.body.addedDeviceIds).toEqual([laptopDeviceId]);

    const again = await alice.client.request(
      "POST",
      `/api/conversations/${conversationId}/messages/${messageId}/device-keys`,
      {
        body: {
          envelopes: [{ deviceId: laptopDeviceId, ...envelope }],
        },
      },
    );
    expect(again.status).toBe(201);
    expect(again.body.addedDeviceIds).toEqual([]);

    // 한 번 보기 메시지는 기기 봉투로 공유할 수 없다.
    const devicesAfter = await activeDevices(alice.client, conversationId);
    expect(devicesAfter).toHaveLength(3);
    const viewOnce = await sendMessageWithKey(
      alice,
      conversationId,
      devicesAfter,
      "share-vo",
      "secret",
      { viewOnce: true },
    );
    expect(viewOnce.response.status).toBe(201);
    const viewOnceId = viewOnce.response.body.message.id as string;
    const viewOnceShare = await alice.client.request(
      "POST",
      `/api/conversations/${conversationId}/messages/${viewOnceId}/device-keys`,
      {
        body: {
          envelopes: [{ deviceId: laptopDeviceId, ...envelope }],
        },
      },
    );
    expect(viewOnceShare.status).toBe(400);
    expect(viewOnceShare.body.error.code).toBe("HISTORY_SHARING_VIEW_ONCE");
  });
});

