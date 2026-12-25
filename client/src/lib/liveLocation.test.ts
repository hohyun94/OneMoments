import { describe, expect, it } from "vitest";

import {
  LIVE_LOCATION_TTL_OPTIONS,
  findActiveIncomingShare,
  type LiveShareSummary,
} from "./liveLocation.ts";

function share(overrides: Partial<LiveShareSummary> = {}): LiveShareSummary {
  return {
    id: "share-1",
    label: null,
    ownerUserId: "peer-1",
    ownerUsername: "peer",
    isOwner: false,
    viewerCount: 1,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    lastPointAt: null,
    ...overrides,
  };
}

describe("live location helpers", () => {
  it("finds an active incoming share from a conversation participant", () => {
    const found = findActiveIncomingShare(
      [share()],
      ["peer-1"],
      Date.parse("2026-12-25T00:00:00.000Z"),
    );
    expect(found?.id).toBe("share-1");
  });

  it("ignores own, expired, and unrelated shares", () => {
    const now = Date.parse("2026-12-25T00:00:00.000Z");
    expect(
      findActiveIncomingShare(
        [share({ isOwner: true })],
        ["peer-1"],
        now,
      ),
    ).toBeNull();
    expect(
      findActiveIncomingShare(
        [share({ expiresAt: new Date(now - 1).toISOString() })],
        ["peer-1"],
        now,
      ),
    ).toBeNull();
    expect(
      findActiveIncomingShare(
        [share({ ownerUserId: "someone-else" })],
        ["peer-1"],
        now,
      ),
    ).toBeNull();
  });

  it("offers a seven-day TTL option", () => {
    expect(LIVE_LOCATION_TTL_OPTIONS).toContain(10080);
  });
});
