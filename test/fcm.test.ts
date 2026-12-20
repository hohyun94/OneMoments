import {
  createECDH,
  createVerify,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { FcmConfig } from "../src/config.js";
import {
  buildFcmAssertion,
  resetFcmAccessTokenCache,
  sendFcmMessage,
} from "../src/push/fcm.js";
import { createTestContext, resetDatabase, type TestContext } from "./support/context.js";
import { createIdentity, encryptMessage } from "./support/crypto.js";
import { TestClient } from "./support/http.js";
import { closeSocket, connectAndCollect, sendFrame } from "./support/ws.js";

interface Account {
  client: TestClient;
  identity: ReturnType<typeof createIdentity>;
  userId: string;
  deviceId: string;
  username: string;
}

interface FcmRequest {
  authorization: string;
  body: {
    message: {
      token: string;
      data: Record<string, string>;
      android: { priority: string; ttl: string };
    };
  };
}

let ctx: TestContext;
let server: Server;
let tokenRequests: string[] = [];
let fcmRequests: FcmRequest[] = [];
let oauthCount = 0;
let pushPort = 0;
let webPushRequests: Array<{ urgency: string; ttl: string }> = [];
let serviceAccount: { projectId: string; clientEmail: string; privateKey: string };
let publicKeyPem: string;
let fcmConfig: FcmConfig;

/** VAPID 서명 키(테스트용 P-256). web push 통화 경로 검증에 필요하다. */
function vapidKeys(): { publicKey: string; privateKey: string } {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicJwk = pair.publicKey.export({ format: "jwk" }) as { x?: string; y?: string };
  const privateJwk = pair.privateKey.export({ format: "jwk" }) as { d?: string };
  return {
    publicKey: Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(publicJwk.x ?? "", "base64url"),
      Buffer.from(publicJwk.y ?? "", "base64url"),
    ]).toString("base64url"),
    privateKey: privateJwk.d ?? "",
  };
}

/** 브라우저 구독에 해당하는 키 쌍(p256dh 65바이트 비압축 점 + auth 16바이트). */
function subscriptionKeys(): { p256dh: string; auth: string } {
  const ecdh = createECDH("prime256v1");
  return {
    p256dh: ecdh.generateKeys().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
}

async function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** 조건이 참이 될 때까지 기다린다(비동기 푸시 발송 확인용). */
async function waitFor(condition: () => boolean, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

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

/** 발신자 클라이언트로 암호문 메시지를 보낸다(서버 FCM 메시지 알림 검증용). */
async function sendTextMessage(
  sender: Account,
  conversationId: string,
  clientMessageId: string,
  plaintext: string,
): Promise<void> {
  const devicesResponse = await sender.client.request(
    "GET",
    `/api/conversations/${conversationId}/devices`,
  );
  expect(devicesResponse.status).toBe(200);
  const devices = devicesResponse.body.devices as Array<{
    id: string;
    identityPublicKey: string;
  }>;
  const payload = encryptMessage({
    conversationId,
    clientMessageId,
    plaintext,
    sender: sender.identity,
    recipients: devices.map((device) => ({
      deviceId: device.id,
      identityPublicKey: device.identityPublicKey,
    })),
  });
  const sent = await sender.client.request(
    "POST",
    `/api/conversations/${conversationId}/messages`,
    { body: payload },
  );
  expect(sent.status).toBe(201);
}

beforeAll(async () => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  serviceAccount = {
    projectId: "onemoments-test",
    clientEmail: "fcm-test@onemoments-test.iam.gserviceaccount.com",
    privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
  publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();

  server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const body = await readBody(req);
      if (req.method === "POST" && url.pathname === "/token") {
        tokenRequests.push(body);
        oauthCount += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: `access-${oauthCount}`, expires_in: 3600 }));
        return;
      }
      if (req.method === "POST" && url.pathname.endsWith("/messages:send")) {
        const parsed = JSON.parse(body) as FcmRequest["body"];
        fcmRequests.push({
          authorization: String(req.headers.authorization ?? ""),
          body: parsed,
        });
        if (parsed.message.token === "unregistered-token") {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { status: "NOT_FOUND" } }));
          return;
        }
        if (parsed.message.token === "invalid-token") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { details: [{ errorCode: "UNREGISTERED" }] } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ name: "projects/onemoments-test/messages/1" }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/push/web") {
        webPushRequests.push({
          urgency: String(req.headers.urgency ?? ""),
          ttl: String(req.headers.ttl ?? ""),
        });
        res.writeHead(201);
        res.end();
        return;
      }
      res.writeHead(404).end();
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  pushPort = port;
  fcmConfig = {
    serviceAccount,
    tokenUrl: `http://127.0.0.1:${port}/token`,
    apiBaseUrl: `http://127.0.0.1:${port}`,
  };
  ctx = await createTestContext({ fcm: fcmConfig, webPush: vapidKeys() });
});

afterAll(async () => {
  await ctx.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  await resetDatabase(ctx.db);
  resetFcmAccessTokenCache();
  tokenRequests = [];
  fcmRequests = [];
  oauthCount = 0;
  webPushRequests = [];
});

describe("fcm push", () => {
  it("builds a verifiable RS256 assertion for the FCM scope", () => {
    const now = Date.UTC(2026, 0, 1);
    const assertion = buildFcmAssertion(fcmConfig, now);
    const [header, payload, signature] = assertion.split(".");
    expect(header && payload && signature).toBeTruthy();
    const decodedHeader = JSON.parse(
      Buffer.from(header as string, "base64url").toString(),
    ) as { alg: string };
    expect(decodedHeader.alg).toBe("RS256");
    const claims = JSON.parse(Buffer.from(payload as string, "base64url").toString()) as {
      iss: string;
      scope: string;
      aud: string;
      iat: number;
      exp: number;
    };
    expect(claims.iss).toBe(serviceAccount.clientEmail);
    expect(claims.scope).toBe("https://www.googleapis.com/auth/firebase.messaging");
    expect(claims.aud).toBe(fcmConfig.tokenUrl);
    expect(claims.exp - claims.iat).toBe(3600);
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${header}.${payload}`);
    expect(verifier.verify(publicKeyPem, Buffer.from(signature as string, "base64url"))).toBe(
      true,
    );
  });

  it("sends a high-priority data message with a cached OAuth token", async () => {
    const data = {
      type: "call",
      kind: "incoming",
      conversationId: randomUUID(),
      callId: randomUUID(),
      media: "audio",
      title: "OneMoments",
      body: "음성 통화가 걸려왔습니다.",
    };
    const first = await sendFcmMessage(fcmConfig, {
      token: "device-token-1",
      data,
      ttlSeconds: 35,
    });
    const second = await sendFcmMessage(fcmConfig, {
      token: "device-token-1",
      data,
      ttlSeconds: 35,
    });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    // OAuth 토큰은 캐시되어 한 번만 요청한다.
    expect(tokenRequests).toHaveLength(1);
    expect(fcmRequests).toHaveLength(2);
    expect(fcmRequests[0]?.authorization).toBe("Bearer access-1");
    const message = fcmRequests[0]?.body.message;
    expect(message?.token).toBe("device-token-1");
    expect(message?.android).toEqual({ priority: "HIGH", ttl: "35s" });
    expect(Object.values(message?.data ?? {}).every((value) => typeof value === "string")).toBe(
      true,
    );
    expect(JSON.stringify(message?.data)).not.toContain("sdp");
  });

  it("flags unregistered tokens so the caller can delete them", async () => {
    const notFound = await sendFcmMessage(fcmConfig, {
      token: "unregistered-token",
      data: { type: "call" },
      ttlSeconds: 35,
    });
    expect(notFound).toEqual({ status: 404, unregistered: true });
    const invalid = await sendFcmMessage(fcmConfig, {
      token: "invalid-token",
      data: { type: "call" },
      ttlSeconds: 35,
    });
    expect(invalid).toEqual({ status: 400, unregistered: true });
  });


  it("registers native tokens and exposes offline push-capable call targets", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);

    const noCsrf = await bob.client.request("POST", "/api/push/native", {
      body: { token: "native-token-bob-1", platform: "android" },
      csrf: false,
    });
    expect(noCsrf.status).toBe(403);

    const invalid = await bob.client.request("POST", "/api/push/native", {
      body: { token: "short", platform: "android" },
    });
    expect(invalid.status).toBe(400);

    const registered = await bob.client.request("POST", "/api/push/native", {
      body: { token: "native-token-bob-1", platform: "android" },
    });
    expect(registered.status).toBe(201);
    // 토큰 원문은 응답에 담지 않는다.
    expect(JSON.stringify(registered.body)).not.toContain("native-token-bob-1");

    const targets = await alice.client.request(
      "GET",
      `/api/call/targets?conversationId=${conversationId}`,
    );
    expect(targets.status).toBe(200);
    expect(targets.body.targets).toEqual([
      {
        id: bob.deviceId,
        name: "test-device",
        platform: "unknown",
        online: false,
        nativePush: true,
        webPush: false,
      },
    ]);

    // 로그아웃하면 토큰이 정리되어 대상에서 빠진다.
    const logout = await bob.client.request("POST", "/api/auth/logout");
    expect(logout.status).toBe(204);
    const afterLogout = await alice.client.request(
      "GET",
      `/api/call/targets?conversationId=${conversationId}`,
    );
    expect(afterLogout.body.targets).toHaveLength(0);
  });

  it("wakes an offline native device with FCM, then completes over WS", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const registered = await bob.client.request("POST", "/api/push/native", {
      body: { token: randomUUID(), platform: "android" },
    });
    expect(registered.status).toBe(201);

    const aliceSocket = await connectAndCollect(ctx.wsUrl, alice.client.cookieHeader());
    await aliceSocket.frames.next((frame) => frame.type === "ready");
    let bobSocket: Awaited<ReturnType<typeof connectAndCollect>> | null = null;
    try {
      const callId = randomUUID();
      sendFrame(aliceSocket.socket, {
        type: "call.invite",
        conversationId,
        callId,
        media: "audio",
        toDeviceId: bob.deviceId,
      });
      await waitFor(() => fcmRequests.some((entry) => entry.body.message.data.callId === callId));
      const incoming = fcmRequests.find((entry) => entry.body.message.data.callId === callId);
      expect(incoming?.body.message.data.kind).toBe("incoming");
      expect(incoming?.body.message.data.conversationId).toBe(conversationId);
      expect(incoming?.body.message.data.media).toBe("audio");
      expect(incoming?.body.message.data.callerName).toBe(alice.username);
      expect(incoming?.body.message.android).toEqual({ priority: "HIGH", ttl: "35s" });
      expect(JSON.stringify(incoming?.body.message.data)).not.toContain("sdp");

      // 대상이 알림을 눌러 앱을 열면 WS 재연결 후 발신자의 재초대가 WS 로 도착한다.
      bobSocket = await connectAndCollect(ctx.wsUrl, bob.client.cookieHeader());
      await bobSocket.frames.next((frame) => frame.type === "ready");
      sendFrame(aliceSocket.socket, {
        type: "call.invite",
        conversationId,
        callId,
        media: "audio",
        toDeviceId: bob.deviceId,
      });
      const invite = await bobSocket.frames.next((frame) => frame.type === "call.invite");
      expect(invite.callId).toBe(callId);
      expect(invite.fromUsername).toBe(alice.username);
      sendFrame(bobSocket.socket, {
        type: "call.accept",
        conversationId,
        callId,
        media: "audio",
        toDeviceId: alice.deviceId,
      });
      const accepted = await aliceSocket.frames.next(
        (frame) => frame.type === "call.accepted",
      );
      expect(accepted.callId).toBe(callId);
      // 대상이 온라인이므로 "다른 기기에서 받음" FCM 은 보내지 않는다.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        fcmRequests.filter((entry) => entry.body.message.data.kind === "ended"),
      ).toHaveLength(0);
    } finally {
      if (bobSocket) await closeSocket(bobSocket.socket);
      await closeSocket(aliceSocket.socket);
    }
  });

  it("sends a missed-call FCM when an offline target does not answer", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const registered = await bob.client.request("POST", "/api/push/native", {
      body: { token: randomUUID(), platform: "android" },
    });
    expect(registered.status).toBe(201);

    const aliceSocket = await connectAndCollect(ctx.wsUrl, alice.client.cookieHeader());
    await aliceSocket.frames.next((frame) => frame.type === "ready");
    try {
      const callId = randomUUID();
      sendFrame(aliceSocket.socket, {
        type: "call.invite",
        conversationId,
        callId,
        media: "video",
        toDeviceId: bob.deviceId,
      });
      await waitFor(() =>
        fcmRequests.some(
          (entry) => entry.body.message.data.callId === callId &&
            entry.body.message.data.kind === "incoming",
        ),
      );
      sendFrame(aliceSocket.socket, { type: "call.cancel", conversationId, callId });
      await waitFor(() =>
        fcmRequests.some(
          (entry) => entry.body.message.data.callId === callId &&
            entry.body.message.data.kind === "missed",
        ),
      );
      const missed = fcmRequests.find(
        (entry) => entry.body.message.data.callId === callId &&
          entry.body.message.data.kind === "missed",
      );
      expect(missed?.body.message.data.body).toBe("부재중 영상 통화가 있습니다.");
    } finally {
      await closeSocket(aliceSocket.socket);
    }
  });

  it("reaches an offline browser device via web push when it is the selected target", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);
    const keys = subscriptionKeys();
    const subscription = await bob.client.request("POST", "/api/push/subscriptions", {
      body: { endpoint: `http://127.0.0.1:${pushPort}/push/web`, keys },
    });
    expect(subscription.status).toBe(201);

    // 로그인된 브라우저(Web Push 구독)는 오프라인이어도 통화 대상으로 노출된다.
    const targets = await alice.client.request(
      "GET",
      `/api/call/targets?conversationId=${conversationId}`,
    );
    expect(targets.status).toBe(200);
    const target = (
      targets.body.targets as Array<{
        id: string;
        online: boolean;
        nativePush: boolean;
        webPush: boolean;
      }>
    ).find((entry) => entry.id === bob.deviceId);
    expect(target).toMatchObject({ online: false, nativePush: false, webPush: true });

    const aliceSocket = await connectAndCollect(ctx.wsUrl, alice.client.cookieHeader());
    await aliceSocket.frames.next((frame) => frame.type === "ready");
    try {
      const callId = randomUUID();
      sendFrame(aliceSocket.socket, {
        type: "call.invite",
        conversationId,
        callId,
        media: "audio",
        toDeviceId: bob.deviceId,
      });
      await waitFor(() => webPushRequests.length === 1);
      expect(webPushRequests[0]).toEqual({ urgency: "high", ttl: "35" });
      // 네이티브 토큰이 없으므로 FCM 은 보내지 않는다.
      expect(fcmRequests).toHaveLength(0);

      // 취소하면 같은 tag 의 부재중 알림이 오프라인 구독으로 이어서 발송된다.
      sendFrame(aliceSocket.socket, { type: "call.cancel", conversationId, callId });
      await waitFor(() => webPushRequests.length === 2);
    } finally {
      await closeSocket(aliceSocket.socket);
    }
  });

  it("notifies offline native devices about a new message, but not the sender or online devices", async () => {
    const alice = await registerAccount("alice");
    const bob = await registerAccount("bob");
    const conversationId = await createConversation(alice, bob);

    const bobToken = "bob-native-message-token-1";
    const aliceToken = "alice-native-message-token-1";
    expect(
      (
        await bob.client.request("POST", "/api/push/native", {
          body: { token: bobToken, platform: "android" },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await alice.client.request("POST", "/api/push/native", {
          body: { token: aliceToken, platform: "android" },
        })
      ).status,
    ).toBe(201);

    await sendTextMessage(alice, conversationId, "msg-native-1", "안녕, 비밀 메시지");
    await waitFor(() =>
      fcmRequests.some((entry) => entry.body.message.data.type === "message"),
    );
    const messagePush = fcmRequests.find(
      (entry) => entry.body.message.data.type === "message",
    );
    // 수신자(bob)의 네이티브 기기로만 간다 — 발신자(alice) 기기에는 보내지 않는다.
    expect(messagePush?.body.message.token).toBe(bobToken);
    expect(messagePush?.body.message.data).toMatchObject({
      type: "message",
      conversationId,
      title: "OneMoments",
      body: "새 메시지가 도착했습니다.",
      tag: `onemoments-message-${conversationId}`,
    });
    expect(messagePush?.body.message.android).toEqual({ priority: "HIGH", ttl: "3600s" });
    const serialized = JSON.stringify(messagePush?.body.message.data);
    expect(serialized).not.toContain("비밀 메시지");
    expect(serialized).not.toContain(alice.username);
    expect(
      fcmRequests.filter((entry) => entry.body.message.token === aliceToken),
    ).toHaveLength(0);

    // bob 이 앱(WS)을 보고 있으면(온라인) 앱 안에서 바로 표시되므로 FCM 을 보내지 않는다.
    const beforeCount = fcmRequests.length;
    const bobSocket = await connectAndCollect(ctx.wsUrl, bob.client.cookieHeader());
    await bobSocket.frames.next((frame) => frame.type === "ready");
    try {
      await sendTextMessage(alice, conversationId, "msg-native-2", "두 번째 메시지");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(fcmRequests).toHaveLength(beforeCount);
    } finally {
      await closeSocket(bobSocket.socket);
    }
  });
});

