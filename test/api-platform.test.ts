import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestContext, resetDatabase, type TestContext } from "./support/context.js";
import { createIdentity } from "./support/crypto.js";
import { TestClient } from "./support/http.js";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await resetDatabase(ctx.db);
});

describe("device platform metadata", () => {
  it("stores the platform reported at registration and returns it in device lists", async () => {
    const client = new TestClient(ctx.baseUrl);
    const identity = createIdentity();
    const username = `platform${randomUUID().slice(0, 8)}`;

    const registered = await client.register(username, identity, {
      platform: "ios",
    });
    expect(registered.status).toBe(201);
    expect(registered.body.device.platform).toBe("ios");
    expect(registered.body.device.nameCustom).toBe(false);

    const me = await client.request("GET", "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.devices[0].platform).toBe("ios");

    const devices = await client.request("GET", "/api/devices");
    expect(devices.status).toBe(200);
    expect(devices.body.devices[0].platform).toBe("ios");
  });

  it("defaults to unknown when the client omits platform", async () => {
    const client = new TestClient(ctx.baseUrl);
    const identity = createIdentity();
    const username = `legacy${randomUUID().slice(0, 8)}`;

    const registered = await client.register(username, identity);
    expect(registered.status).toBe(201);
    expect(registered.body.device.platform).toBe("unknown");
  });

  it("stores platform for a newly added device and validates the enum", async () => {
    const client = new TestClient(ctx.baseUrl);
    const identity = createIdentity();
    const username = `multi${randomUUID().slice(0, 8)}`;
    const registered = await client.register(username, identity, {
      platform: "desktop",
    });
    expect(registered.status).toBe(201);

    const added = await client.addDevice("phone", createIdentity(), {
      platform: "android",
    });
    expect(added.status).toBe(201);
    expect(added.body.device.platform).toBe("android");

    const devices = await client.request("GET", "/api/devices");
    expect(devices.body.devices.map((device: { platform: string }) => device.platform)).toEqual(
      expect.arrayContaining(["desktop", "android"]),
    );

    const invalidClient = new TestClient(ctx.baseUrl);
    const invalid = await invalidClient.request("POST", "/api/auth/register", {
      body: {
        username: `invalid${randomUUID().slice(0, 8)}`,
        password: "password-12345",
        device: {
          name: "bad-device",
          platform: "symbian",
          identityPublicKey: identity.identity.publicKeyBase64,
          signingPublicKey: identity.signing.publicKeyBase64,
        },
      },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("renames an owned device and rejects invalid or foreign updates", async () => {
    const aliceClient = new TestClient(ctx.baseUrl);
    const aliceIdentity = createIdentity();
    const alice = await aliceClient.register(`name${randomUUID().slice(0, 8)}`, aliceIdentity);
    expect(alice.status).toBe(201);
    const deviceId = alice.body.device.id as string;

    const renamed = await aliceClient.request("PUT", `/api/devices/${deviceId}/name`, {
      body: { name: "내 아이폰" },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.device.name).toBe("내 아이폰");
    expect(renamed.body.device.nameCustom).toBe(true);

    const me = await aliceClient.request("GET", "/api/auth/me");
    expect(me.body.deviceAlias).toBe("내 아이폰");

    const devices = await aliceClient.request("GET", "/api/devices");
    expect(
      devices.body.devices.find((device: { id: string }) => device.id === deviceId).name,
    ).toBe("내 아이폰");

    const empty = await aliceClient.request("PUT", `/api/devices/${deviceId}/name`, {
      body: { name: "   " },
    });
    expect(empty.status).toBe(400);

    const tooLong = await aliceClient.request("PUT", `/api/devices/${deviceId}/name`, {
      body: { name: "x".repeat(65) },
    });
    expect(tooLong.status).toBe(400);

    const noCsrf = await aliceClient.request("PUT", `/api/devices/${deviceId}/name`, {
      body: { name: "no csrf" },
      csrf: false,
    });
    expect(noCsrf.status).toBe(403);

    const bobClient = new TestClient(ctx.baseUrl);
    const bobIdentity = createIdentity();
    const bob = await bobClient.register(`other${randomUUID().slice(0, 8)}`, bobIdentity);
    expect(bob.status).toBe(201);
    const foreign = await bobClient.request("PUT", `/api/devices/${deviceId}/name`, {
      body: { name: "탈취" },
    });
    expect(foreign.status).toBe(404);
  });
  it("exposes participant device names to conversation members only", async () => {
    const aliceClient = new TestClient(ctx.baseUrl);
    const alice = await aliceClient.register(`meta${randomUUID().slice(0, 8)}`, createIdentity(), {
      deviceName: "Alice laptop",
      platform: "desktop",
    });
    expect(alice.status).toBe(201);

    const bobClient = new TestClient(ctx.baseUrl);
    const bob = await bobClient.register(`metab${randomUUID().slice(0, 8)}`, createIdentity(), {
      deviceName: "Bob phone",
      platform: "ios",
    });
    expect(bob.status).toBe(201);

    const created = await aliceClient.request("POST", "/api/conversations", {
      body: { peerUserId: bob.body.user.id },
    });
    expect(created.status).toBe(201);
    const conversationId = created.body.conversation.id as string;

    // 참여자는 상대 기기의 이름·플랫폼 메타데이터를 함께 받는다.
    const devices = await aliceClient.request(
      "GET",
      `/api/conversations/${conversationId}/devices`,
    );
    expect(devices.status).toBe(200);
    const bobDevice = devices.body.devices.find(
      (device: { id: string }) => device.id === bob.body.device.id,
    );
    expect(bobDevice.name).toBe("Bob phone");
    expect(bobDevice.platform).toBe("ios");
    // 소유자 전용 필드(세션·자동 로그아웃·폐기 시각)는 내려가지 않는다.
    expect(bobDevice).not.toHaveProperty("idleTimeoutSeconds");
    expect(bobDevice).not.toHaveProperty("revokedAt");
    expect(bobDevice).not.toHaveProperty("lastSeenAt");

    // 비참여자는 대화 기기 목록을 볼 수 없다.
    const outsider = new TestClient(ctx.baseUrl);
    const outsiderRegistered = await outsider.register(
      `out${randomUUID().slice(0, 8)}`,
      createIdentity(),
    );
    expect(outsiderRegistered.status).toBe(201);
    const forbidden = await outsider.request(
      "GET",
      `/api/conversations/${conversationId}/devices`,
    );
    expect(forbidden.status).toBe(404);
  });

});
