import { describe, expect, it } from "vitest";

import {
  LIVE_LOCATION_TTL_OPTIONS,
  LIVE_SHARE_FRESH_MS,
  findActiveIncomingShare,
  findLiveIncomingShare,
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
    lastPointAt: new Date(Date.now() - 30_000).toISOString(),
    ...overrides,
  };
}

describe("live location helpers", () => {
  it("finds a fresh incoming share from a conversation participant", () => {
    const now = Date.now();
    const found = findLiveIncomingShare([share()], ["peer-1"], now);
    expect(found?.id).toBe("share-1");
  });

  it("ignores own, expired, stale, and unrelated shares", () => {
    const now = Date.now();
    expect(
      findLiveIncomingShare([share({ isOwner: true })], ["peer-1"], now),
    ).toBeNull();
    expect(
      findLiveIncomingShare(
        [share({ expiresAt: new Date(now - 1).toISOString() })],
        ["peer-1"],
        now,
      ),
    ).toBeNull();
    expect(
      findLiveIncomingShare(
        [
          share({
            lastPointAt: new Date(now - LIVE_SHARE_FRESH_MS - 1).toISOString(),
          }),
        ],
        ["peer-1"],
        now,
      ),
    ).toBeNull();
    expect(
      findLiveIncomingShare(
        [share({ ownerUserId: "someone-else" })],
        ["peer-1"],
        now,
      ),
    ).toBeNull();
    expect(
      findLiveIncomingShare(
        [share({ lastPointAt: null })],
        ["peer-1"],
        now,
      ),
    ).toBeNull();
  });

  it("keeps an active share available when its last point is stale", () => {
    const now = Date.now();
    const stale = share({
      lastPointAt: new Date(now - LIVE_SHARE_FRESH_MS - 1).toISOString(),
    });
    expect(findLiveIncomingShare([stale], ["peer-1"], now)).toBeNull();
    expect(findActiveIncomingShare([stale], ["peer-1"], now)?.id).toBe("share-1");
  });

  it("keeps an active share visible before the first point arrives", () => {
    const now = Date.now();
    const empty = share({ lastPointAt: null });
    expect(findLiveIncomingShare([empty], ["peer-1"], now)).toBeNull();
    expect(findActiveIncomingShare([empty], ["peer-1"], now)?.id).toBe("share-1");
  });

  it("offers a seven-day session validity option", () => {
    expect(LIVE_LOCATION_TTL_OPTIONS).toContain(10080);
  });
});

