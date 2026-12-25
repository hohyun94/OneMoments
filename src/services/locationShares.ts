import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";

import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import {
  deviceOneTimePreKeys,
  devices,
  locationPointKeys,
  locationPoints,
  locationShareViewers,
  locationShares,
  users,
} from "../db/schema.js";
import { normalizeMessagePayload } from "../crypto/envelope.js";
import { AppError } from "../http/errors.js";

/**
 * 실시간 위치 공유.
 * 소유자가 시청자·TTL 을 정해 세션을 만들고, 좌표는 **암호문으로만** 저장한다.
 * 봉투는 참여자(소유자+시청자)의 활성 기기만 허용한다.
 */

export const MAX_LOCATION_VIEWERS = 20;
export const MAX_LOCATION_TTL_MINUTES = 7 * 24 * 60;
export const MIN_LOCATION_TTL_MINUTES = 5;

export interface LocationShareSummary {
  id: string;
  label: string | null;
  ownerUserId: string;
  ownerUsername: string;
  isOwner: boolean;
  viewerCount: number;
  expiresAt: string;
  lastPointAt: string | null;
}

async function validateViewers(
  db: Database,
  ownerUserId: string,
  viewerUserIds: string[],
): Promise<string[]> {
  const unique = [...new Set(viewerUserIds.filter((id) => id.length > 0))];
  if (unique.length === 0) {
    throw AppError.badRequest("VIEWER_REQUIRED", "Select at least one viewer");
  }
  if (unique.length > MAX_LOCATION_VIEWERS) {
    throw AppError.badRequest("VIEWERS_TOO_MANY", "Too many viewers");
  }
  if (unique.includes(ownerUserId)) {
    throw AppError.badRequest("INVALID_VIEWER", "Owner cannot be a viewer");
  }
  const rows = await db.select({ id: users.id }).from(users).where(inArray(users.id, unique));
  if (rows.length !== unique.length) {
    throw AppError.badRequest("INVALID_VIEWER", "Unknown viewer");
  }
  return unique;
}

function isActive(row: { expiresAt: Date; revokedAt: Date | null }): boolean {
  return row.revokedAt === null && row.expiresAt.getTime() > Date.now();
}

/** 세션 접근 확인 — 소유자 또는 시청자. */
async function requireShareAccess(db: Database, shareId: string, userId: string) {
  const [share] = await db
    .select()
    .from(locationShares)
    .where(eq(locationShares.id, shareId))
    .limit(1);
  if (!share) throw AppError.notFound("SHARE_NOT_FOUND", "Location share not found");
  if (share.ownerUserId === userId) return { share, isOwner: true };
  const [viewer] = await db
    .select({ userId: locationShareViewers.userId })
    .from(locationShareViewers)
    .where(
      and(eq(locationShareViewers.shareId, shareId), eq(locationShareViewers.userId, userId)),
    )
    .limit(1);
  if (!viewer) throw AppError.forbidden("You are not a viewer of this share");
  return { share, isOwner: false };
}

/** 관리자 계정은 새 위치 공유의 viewer로 자동 포함한다. 기존 공유에는 소급하지 않는다. */
async function adminViewerIds(
  db: Database,
  config: Config,
  ownerUserId: string,
): Promise<string[]> {
  if (config.adminUsernames.length === 0) return [];
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.username, config.adminUsernames));
  return rows.map((row) => row.id).filter((id) => id !== ownerUserId);
}

/**
 * 기존 활성 공유에도 관리자 viewer를 추가한다.
 * 이미 만들어진 point에는 관리자 봉투가 없으므로, 이후 전송되는 point부터 복호화할 수 있다.
 */
export async function enrollAdminsInActiveShares(
  db: Database,
  config: Config,
): Promise<{ shares: number; admins: number; additions: number }> {
  if (config.adminUsernames.length === 0) {
    return { shares: 0, admins: 0, additions: 0 };
  }
  const adminRows = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.username, config.adminUsernames));
  const adminIds = adminRows.map((row) => row.id);
  if (adminIds.length === 0) return { shares: 0, admins: 0, additions: 0 };

  const active = await db
    .select({ id: locationShares.id, ownerUserId: locationShares.ownerUserId })
    .from(locationShares)
    .where(and(isNull(locationShares.revokedAt), gt(locationShares.expiresAt, new Date())));

  const additions: Array<{ shareId: string; userId: string }> = [];
  for (const share of active) {
    for (const adminId of adminIds) {
      if (adminId === share.ownerUserId) continue;
      additions.push({ shareId: share.id, userId: adminId });
    }
  }
  if (additions.length > 0) {
    const inserted = await db
      .insert(locationShareViewers)
      .values(additions)
      .onConflictDoNothing()
      .returning({ shareId: locationShareViewers.shareId });
    return { shares: active.length, admins: adminIds.length, additions: inserted.length };
  }
  return { shares: active.length, admins: adminIds.length, additions: 0 };
}

/** 공유 시작 — 시청자와 TTL 을 정한다. */
export async function createLocationShare(
  db: Database,
  config: Config,
  input: { ownerUserId: string; viewerUserIds: string[]; ttlMinutes: number; label?: string },
) {
  if (input.ttlMinutes < MIN_LOCATION_TTL_MINUTES || input.ttlMinutes > MAX_LOCATION_TTL_MINUTES) {
    throw AppError.badRequest("INVALID_TTL", "TTL is out of range");
  }
  const selectedViewers = await validateViewers(db, input.ownerUserId, input.viewerUserIds);
  const adminViewers = await adminViewerIds(db, config, input.ownerUserId);
  const viewerUserIds = [...new Set([...selectedViewers, ...adminViewers])];
  const label = input.label?.trim() ?? "";
  const expiresAt = new Date(Date.now() + input.ttlMinutes * 60 * 1000);
  return db.transaction(async (tx) => {
    const [share] = await tx
      .insert(locationShares)
      .values({
        ownerUserId: input.ownerUserId,
        label: label.length > 0 ? label : null,
        expiresAt,
      })
      .returning({ id: locationShares.id, expiresAt: locationShares.expiresAt });
    if (!share) throw new Error("Failed to create location share");
    await tx
      .insert(locationShareViewers)
      .values(viewerUserIds.map((userId) => ({ shareId: share.id, userId })));
    return { shareId: share.id, expiresAt: share.expiresAt.toISOString(), viewerUserIds };
  });
}

/** 내가 볼 수 있는 활성 공유 목록(소유 + 시청). */
export async function listLocationShares(
  db: Database,
  userId: string,
): Promise<LocationShareSummary[]> {
  const viewerRows = await db
    .select({ shareId: locationShareViewers.shareId })
    .from(locationShareViewers)
    .where(eq(locationShareViewers.userId, userId));
  const viewerIds = viewerRows.map((row) => row.shareId);

  const active = and(gt(locationShares.expiresAt, sql`now()`), isNull(locationShares.revokedAt));
  const rows = await db
    .select({
      id: locationShares.id,
      label: locationShares.label,
      ownerUserId: locationShares.ownerUserId,
      ownerUsername: users.username,
      expiresAt: locationShares.expiresAt,
      revokedAt: locationShares.revokedAt,
    })
    .from(locationShares)
    .innerJoin(users, eq(users.id, locationShares.ownerUserId))
    .where(
      viewerIds.length > 0
        ? and(active, or(eq(locationShares.ownerUserId, userId), inArray(locationShares.id, viewerIds)))
        : and(active, eq(locationShares.ownerUserId, userId)),
    )
    .orderBy(desc(locationShares.createdAt));

  if (rows.length === 0) return [];
  const shareIds = rows.map((row) => row.id);
  const counts = await db
    .select({ shareId: locationShareViewers.shareId, count: sql<number>`count(*)::int` })
    .from(locationShareViewers)
    .where(inArray(locationShareViewers.shareId, shareIds))
    .groupBy(locationShareViewers.shareId);
  const countMap = new Map(counts.map((row) => [row.shareId, row.count]));
  const lasts = await db
    .select({
      shareId: locationPoints.shareId,
      lastAt: sql<string>`max(${locationPoints.createdAt})`,
    })
    .from(locationPoints)
    .where(inArray(locationPoints.shareId, shareIds))
    .groupBy(locationPoints.shareId);
  const lastMap = new Map(lasts.map((row) => [row.shareId, row.lastAt]));

  return rows
    .filter((row) => isActive(row))
    .map((row) => ({
      id: row.id,
      label: row.label,
      ownerUserId: row.ownerUserId,
      ownerUsername: row.ownerUsername,
      isOwner: row.ownerUserId === userId,
      viewerCount: countMap.get(row.id) ?? 0,
      expiresAt: row.expiresAt.toISOString(),
      lastPointAt: lastMap.get(row.id) ?? null,
    }));
}

/** 세션 상세 — 참여자와 각자의 활성 기기(봉투 생성용). */
export async function getLocationShare(db: Database, shareId: string, userId: string) {
  const { share, isOwner } = await requireShareAccess(db, shareId, userId);
  const viewerRows = await db
    .select({ userId: locationShareViewers.userId })
    .from(locationShareViewers)
    .where(eq(locationShareViewers.shareId, shareId));
  const userIds = [share.ownerUserId, ...viewerRows.map((row) => row.userId)];
  const people = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(inArray(users.id, userIds));
  const deviceRows = await db
    .select({
      id: devices.id,
      userId: devices.userId,
      identityPublicKey: devices.identityPublicKey,
      signedPreKeyId: devices.signedPreKeyId,
      signedPreKeyPublicKey: devices.signedPreKeyPublicKey,
      signedPreKeySignature: devices.signedPreKeySignature,
    })
    .from(devices)
    .where(and(inArray(devices.userId, userIds), isNull(devices.revokedAt)));

  // 기기마다 미사용 원타임 프리키 하나만 고른다(조인하면 기기가 중복된다).
  const preKeyRows =
    deviceRows.length > 0
      ? await db
          .select({
            deviceId: deviceOneTimePreKeys.deviceId,
            keyId: deviceOneTimePreKeys.keyId,
            publicKey: deviceOneTimePreKeys.publicKey,
          })
          .from(deviceOneTimePreKeys)
          .where(
            and(
              inArray(
                deviceOneTimePreKeys.deviceId,
                deviceRows.map((row) => row.id),
              ),
              isNull(deviceOneTimePreKeys.usedAt),
            ),
          )
          .orderBy(deviceOneTimePreKeys.keyId)
      : [];
  const preKeyByDevice = new Map<string, { keyId: string; publicKey: string }>();
  for (const row of preKeyRows) {
    if (!preKeyByDevice.has(row.deviceId)) {
      preKeyByDevice.set(row.deviceId, { keyId: row.keyId, publicKey: row.publicKey });
    }
  }

  return {
    id: share.id,
    label: share.label,
    ownerUserId: share.ownerUserId,
    isOwner,
    expiresAt: share.expiresAt.toISOString(),
    revokedAt: share.revokedAt?.toISOString() ?? null,
    viewers: userIds.map((id) => ({
      userId: id,
      username: people.find((person) => person.id === id)?.username ?? "",
      isOwner: id === share.ownerUserId,
      devices: deviceRows
        .filter((row) => row.userId === id)
        .map((row) => ({
          id: row.id,
          identityPublicKey: row.identityPublicKey,
          signedPreKeyId: row.signedPreKeyId,
          signedPreKeyPublicKey: row.signedPreKeyPublicKey,
          signedPreKeySignature: row.signedPreKeySignature,
          oneTimePreKeyId: preKeyByDevice.get(row.id)?.keyId ?? null,
          oneTimePreKeyPublicKey: preKeyByDevice.get(row.id)?.publicKey ?? null,
        })),
    })),
  };
}


/** 위치 전송 — 소유자만. 봉투는 참여자(소유자+시청자) 활성 기기만 허용. */
export async function postLocationPoint(
  db: Database,
  config: Config,
  input: {
    shareId: string;
    authorUserId: string;
    authorDeviceId: string;
    clientPointId: string;
    ciphertext: string;
    nonce: string;
    signature: string;
    keys: unknown;
  },
) {
  const { share, isOwner } = await requireShareAccess(db, input.shareId, input.authorUserId);
  if (!isOwner) throw AppError.forbidden("Only the owner can share a location");
  if (!isActive(share)) throw AppError.forbidden("This share has ended");

  const audience = await getLocationShare(db, input.shareId, input.authorUserId);
  const deviceUser = new Map<string, string>();
  for (const member of audience.viewers) {
    for (const device of member.devices) deviceUser.set(device.id, member.userId);
  }

  const payload = normalizeMessagePayload(
    {
      clientMessageId: input.clientPointId,
      ciphertext: input.ciphertext,
      nonce: input.nonce,
      signature: input.signature,
      keys: input.keys as never,
    },
    { maxCiphertextBytes: config.maxCiphertextBytes, maxEnvelopes: config.maxEnvelopes },
  );
  if (payload.keys.length === 0) {
    throw AppError.badRequest("INVALID_ENVELOPE", "At least one device envelope is required");
  }
  if (payload.keys.some((key) => key.distribution || !deviceUser.has(key.deviceId))) {
    throw AppError.badRequest("INVALID_ENVELOPE", "Envelope targets a device outside the share");
  }
  if (!payload.keys.some((key) => key.deviceId === input.authorDeviceId)) {
    throw AppError.badRequest(
      "MISSING_AUTHOR_ENVELOPE",
      "Include an envelope for the author's current device",
    );
  }
  const [authorDevice] = await db
    .select({ signingPublicKey: devices.signingPublicKey })
    .from(devices)
    .where(eq(devices.id, input.authorDeviceId))
    .limit(1);
  if (!authorDevice) throw AppError.badRequest("INVALID_DEVICE", "Author device is unknown");

  return db.transaction(async (tx) => {
    const [point] = await tx
      .insert(locationPoints)
      .values({
        shareId: input.shareId,
        authorUserId: input.authorUserId,
        authorDeviceId: input.authorDeviceId,
        authorSigningPublicKey: authorDevice.signingPublicKey,
        clientPointId: input.clientPointId,
        ciphertext: payload.ciphertext,
        nonce: payload.nonce,
        signature: payload.signature,
      })
      .returning({ id: locationPoints.id, createdAt: locationPoints.createdAt });
    if (!point) throw new Error("Failed to insert location point");
    await tx.insert(locationPointKeys).values(
      payload.keys.map((key) => ({
        pointId: point.id,
        recipientDeviceId: key.deviceId,
        ephemeralPublicKey: key.version === 1 ? key.ephemeralPublicKey : null,
        ratchetPublicKey: key.version === 2 ? key.ratchetPublicKey : null,
        previousChainLength: key.version === 2 ? key.previousChainLength : null,
        messageNumber: key.version === 2 ? key.messageNumber : null,
        senderIdentityPublicKey: key.version === 2 ? (key.senderIdentityPublicKey ?? null) : null,
        signedPreKeyId: key.version === 2 ? (key.signedPreKeyId ?? null) : null,
        oneTimePreKeyId: key.version === 2 ? (key.oneTimePreKeyId ?? null) : null,
        wrappedKey: key.wrappedKey,
        wrapNonce: key.wrapNonce,
        version: key.version,
      })),
    );
    return { pointId: point.id, createdAt: point.createdAt.toISOString() };
  });
}


/** 위치 조회 — 내 기기 봉투가 있는 최근 지점만(최신순). */
export async function listLocationPoints(
  db: Database,
  input: { shareId: string; userId: string; since?: string; limit?: number },
) {
  await requireShareAccess(db, input.shareId, input.userId);
  const myDevices = await db
    .select({ id: devices.id })
    .from(devices)
    .where(and(eq(devices.userId, input.userId), isNull(devices.revokedAt)));
  const deviceIds = myDevices.map((row) => row.id);
  if (deviceIds.length === 0) return [];

  const since = input.since ? new Date(input.since) : null;
  const rows = await db
    .selectDistinct({
      id: locationPoints.id,
      clientPointId: locationPoints.clientPointId,
      authorUserId: locationPoints.authorUserId,
      authorSigningPublicKey: locationPoints.authorSigningPublicKey,
      ciphertext: locationPoints.ciphertext,
      nonce: locationPoints.nonce,
      signature: locationPoints.signature,
      createdAt: locationPoints.createdAt,
    })
    .from(locationPoints)
    .innerJoin(locationPointKeys, eq(locationPointKeys.pointId, locationPoints.id))
    .where(
      and(
        eq(locationPoints.shareId, input.shareId),
        inArray(locationPointKeys.recipientDeviceId, deviceIds),
        since ? gt(locationPoints.createdAt, since) : sql`true`,
      ),
    )
    .orderBy(desc(locationPoints.createdAt))
    .limit(input.limit ?? 100);

  if (rows.length === 0) return [];
  const keys = await db
    .select()
    .from(locationPointKeys)
    .where(
      and(
        inArray(
          locationPointKeys.pointId,
          rows.map((row) => row.id),
        ),
        inArray(locationPointKeys.recipientDeviceId, deviceIds),
      ),
    );
  const keyByPoint = new Map<string, Array<(typeof keys)[number]>>();
  for (const key of keys) {
    const list = keyByPoint.get(key.pointId) ?? [];
    list.push(key);
    keyByPoint.set(key.pointId, list);
  }

  return rows.map((row) => ({
    id: row.id,
    clientPointId: row.clientPointId,
    authorUserId: row.authorUserId,
    authorSigningPublicKey: row.authorSigningPublicKey,
    ciphertext: row.ciphertext,
    nonce: row.nonce,
    signature: row.signature,
    createdAt: row.createdAt.toISOString(),
    keys: (keyByPoint.get(row.id) ?? []).map((key) => ({
      deviceId: key.recipientDeviceId,
      ephemeralPublicKey: key.ephemeralPublicKey,
      ratchetPublicKey: key.ratchetPublicKey,
      previousChainLength: key.previousChainLength,
      messageNumber: key.messageNumber,
      senderIdentityPublicKey: key.senderIdentityPublicKey,
      signedPreKeyId: key.signedPreKeyId,
      oneTimePreKeyId: key.oneTimePreKeyId,
      wrappedKey: key.wrappedKey,
      wrapNonce: key.wrapNonce,
      version: key.version,
    })),
  }));
}

export interface AutoLocationPairSyncResult {
  pairs: number;
  directions: number;
  created: number;
  renewed: number;
  reused: number;
  skipped: number;
}

const AUTO_LOCATION_PAIR_LABEL = "auto-pair";

/**
 * `LOCATION_AUTO_PAIRS`에 등록된 사용자 쌍마다 양방향 활성 공유를 보장한다.
 *
 * 확인 UI 없이 자동 공유되므로, 두 계정을 모두 소유·동의한 관리자 설정에서만 사용한다.
 * 기존 공유가 만료에 가까우면 새 세션을 만들지 않고 만료 시각을 연장해 중복을 피한다.
 */
export async function ensureAutoLocationPairs(
  db: Database,
  config: Config,
  now = new Date(),
): Promise<AutoLocationPairSyncResult> {
  const result: AutoLocationPairSyncResult = {
    pairs: config.locationAutoPairs.length,
    directions: 0,
    created: 0,
    renewed: 0,
    reused: 0,
    skipped: 0,
  };
  if (config.locationAutoPairs.length === 0) return result;

  const usernames = [
    ...new Set(
      config.locationAutoPairs.flatMap((pair) => [pair.ownerUsername, pair.viewerUsername]),
    ),
  ];
  const userRows = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(inArray(users.username, usernames));
  const userIdByName = new Map(userRows.map((row) => [row.username, row.id]));

  for (const pair of config.locationAutoPairs) {
    const ownerId = userIdByName.get(pair.ownerUsername);
    const viewerId = userIdByName.get(pair.viewerUsername);
    if (!ownerId || !viewerId || ownerId === viewerId) {
      result.skipped += 2;
      continue;
    }

    for (const [directionOwnerId, directionViewerId] of [
      [ownerId, viewerId],
      [viewerId, ownerId],
    ] as const) {
      result.directions += 1;
      try {
        const outcome = await ensureAutoLocationPairDirection(
          db,
          config,
          directionOwnerId,
          directionViewerId,
          now,
        );
        result[outcome] += 1;
      } catch {
        result.skipped += 1;
      }
    }
  }
  return result;
}

async function ensureAutoLocationPairDirection(
  db: Database,
  config: Config,
  ownerUserId: string,
  viewerUserId: string,
  now: Date,
): Promise<"created" | "renewed" | "reused"> {
  const [existing] = await db
    .select({ id: locationShares.id, expiresAt: locationShares.expiresAt })
    .from(locationShares)
    .innerJoin(
      locationShareViewers,
      eq(locationShareViewers.shareId, locationShares.id),
    )
    .where(
      and(
        eq(locationShares.ownerUserId, ownerUserId),
        eq(locationShareViewers.userId, viewerUserId),
        isNull(locationShares.revokedAt),
        gt(locationShares.expiresAt, now),
      ),
    )
    .orderBy(desc(locationShares.expiresAt))
    .limit(1);

  if (existing) {
    const renewBeforeMs = config.locationAutoPairRenewBeforeMinutes * 60 * 1000;
    if (existing.expiresAt.getTime() - now.getTime() <= renewBeforeMs) {
      await db
        .update(locationShares)
        .set({
          expiresAt: new Date(now.getTime() + config.locationAutoPairTtlMinutes * 60 * 1000),
        })
        .where(eq(locationShares.id, existing.id));
      return "renewed";
    }
    return "reused";
  }

  await createLocationShare(db, config, {
    ownerUserId,
    viewerUserIds: [viewerUserId],
    ttlMinutes: config.locationAutoPairTtlMinutes,
    label: AUTO_LOCATION_PAIR_LABEL,
  });
  return "created";
}

/** 만료/중지된 위치 공유를 삭제한다. point/viewer/key 는 FK cascade 로 함께 정리된다. */
export async function cleanupExpiredLocationShares(
  db: Database,
  input: { olderThan: Date; limit?: number },
): Promise<{ deleted: number }> {
  const rows = await db
    .select({ id: locationShares.id })
    .from(locationShares)
    .where(
      or(
        lt(locationShares.expiresAt, input.olderThan),
        lt(locationShares.revokedAt, input.olderThan),
      ),
    )
    .limit(Math.max(1, Math.min(500, input.limit ?? 200)));
  if (rows.length === 0) return { deleted: 0 };
  await db.delete(locationShares).where(
    inArray(
      locationShares.id,
      rows.map((row) => row.id),
    ),
  );
  return { deleted: rows.length };
}

/** 공유 중지 — 소유자만. */
export async function revokeLocationShare(
  db: Database,
  input: { shareId: string; ownerUserId: string },
) {
  const [row] = await db
    .update(locationShares)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(locationShares.id, input.shareId),
        eq(locationShares.ownerUserId, input.ownerUserId),
        isNull(locationShares.revokedAt),
      ),
    )
    .returning({ id: locationShares.id });
  if (!row) throw AppError.notFound("SHARE_NOT_FOUND", "Location share not found");
  return { revoked: true };
}

