import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createLocationShareBodySchema } from "../src/http/validation.js";
import { MAX_LOCATION_TTL_MINUTES } from "../src/services/locationShares.js";

describe("live location TTL limits", () => {
  it("allows shares for up to seven days", () => {
    expect(MAX_LOCATION_TTL_MINUTES).toBe(7 * 24 * 60);
    expect(
      createLocationShareBodySchema.safeParse({
        viewerUserIds: [randomUUID()],
        ttlMinutes: 10080,
      }).success,
    ).toBe(true);
    expect(
      createLocationShareBodySchema.safeParse({
        viewerUserIds: [randomUUID()],
        ttlMinutes: 10081,
      }).success,
    ).toBe(false);
  });
});
