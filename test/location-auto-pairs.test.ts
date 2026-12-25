import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { locationShares, locationShareViewers } from "../src/db/schema.js";
import { ensureAutoLocationPairs } from "../src/services/locationShares.js";
import { createTestContext, resetDatabase, type TestContext } from "./support/context.js";
import { createIdentity } from "./support/crypto.js";
import { TestClient } from "./support/http.js";

let ctx: TestContext;

describe("automatic location pairs", () => {
  beforeEach(async () => {
    ctx = await createTestContext({ autoPairs: ["one:ssuhan"] });
    await resetDatabase(ctx.db);
  });

  afterEach(async () => {
    await ctx.close();
  });

  it("creates both directions once and reuses them", async () => {
    const oneClient = new TestClient(ctx.baseUrl);
    const ssuhanClient = new TestClient(ctx.baseUrl);
    const one = await oneClient.register("one", createIdentity());
    const ssuhan = await ssuhanClient.register("ssuhan", createIdentity());
    expect(one.status).toBe(201);
    expect(ssuhan.status).toBe(201);
    expect(ctx.config.locationAutoPairs).toEqual([
      { ownerUsername: "one", viewerUsername: "ssuhan" },
    ]);

    const first = await ensureAutoLocationPairs(ctx.db, ctx.config);
    expect(first).toMatchObject({
      pairs: 1,
      directions: 2,
      created: 2,
      renewed: 0,
      reused: 0,
      skipped: 0,
    });

    const shares = await ctx.db.select().from(locationShares);
    const viewers = await ctx.db.select().from(locationShareViewers);
    expect(shares).toHaveLength(2);
    for (const ownerId of [one.body.user.id, ssuhan.body.user.id]) {
      const share = shares.find((row) => row.ownerUserId === ownerId);
      const viewerId = ownerId === one.body.user.id
        ? ssuhan.body.user.id
        : one.body.user.id;
      expect(share).toBeDefined();
      expect(
        viewers.some((row) => row.shareId === share?.id && row.userId === viewerId),
      ).toBe(true);
    }

    const second = await ensureAutoLocationPairs(ctx.db, ctx.config);
    expect(second).toMatchObject({
      directions: 2,
      created: 0,
      renewed: 0,
      reused: 2,
      skipped: 0,
    });
    expect(await ctx.db.select().from(locationShares)).toHaveLength(2);
  });

  it("creates the pair when either user lists location shares", async () => {
    const oneClient = new TestClient(ctx.baseUrl);
    const ssuhanClient = new TestClient(ctx.baseUrl);
    await oneClient.register("one", createIdentity());
    await ssuhanClient.register("ssuhan", createIdentity());

    const response = await oneClient.request("GET", "/api/location-shares");
    expect(response.status).toBe(200);
    expect(response.body.shares).toHaveLength(2);
    expect(await ctx.db.select().from(locationShares)).toHaveLength(2);
  });

  it("renews an expiring share instead of creating a duplicate", async () => {
    const oneClient = new TestClient(ctx.baseUrl);
    const ssuhanClient = new TestClient(ctx.baseUrl);
    await oneClient.register("one", createIdentity());
    await ssuhanClient.register("ssuhan", createIdentity());

    await ensureAutoLocationPairs(ctx.db, ctx.config);
    const [first] = await ctx.db.select().from(locationShares);
    expect(first).toBeDefined();
    await ctx.db
      .update(locationShares)
      .set({ expiresAt: new Date(Date.now() + 60_000) })
      .where(eq(locationShares.id, first!.id));

    const result = await ensureAutoLocationPairs(ctx.db, ctx.config);
    expect(result).toMatchObject({ created: 0, renewed: 1, reused: 1 });

    const [updated] = await ctx.db
      .select()
      .from(locationShares)
      .where(eq(locationShares.id, first!.id));
    expect(updated?.expiresAt.getTime()).toBeGreaterThan(
      Date.now() + 6 * 24 * 60 * 60 * 1000,
    );
    expect(await ctx.db.select().from(locationShares)).toHaveLength(2);
  });
});
