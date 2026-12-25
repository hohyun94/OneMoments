import { api } from "./api.ts";
import { decryptMessage, encryptMessage, type StoredIdentity } from "./crypto/index.ts";
import { encodeLocationPayload, parseLocationPayload, type LocationPayload } from "./location.ts";
import type { DeviceKeyEnvelope } from "../types.ts";

/**
 * 실시간 위치 공유 클라이언트.
 *
 * 위치 1건을 기존 봉투 경로로 암호화해 세션에 올린다(`conversationId` = shareId).
 * 서버는 좌표를 모르고, 봉투는 공유 참여자의 활성 기기에만 만들어지므로
 * 시청자에서 제외하면 이후 지점은 복호화되지 않는다.
 */

export const LIVE_LOCATION_TTL_OPTIONS = [15, 60, 480, 1440, 10080] as const;

/** 이 시간 안에 새 위치가 도착해야 '실시간'으로 표시한다. */
export const LIVE_SHARE_FRESH_MS = 2 * 60_000;

export interface LiveShareSummary {
  id: string;
  label: string | null;
  ownerUserId: string;
  ownerUsername: string;
  isOwner: boolean;
  viewerCount: number;
  expiresAt: string;
  lastPointAt: string | null;
}

/** 공유 세션이 살아 있고 마지막 위치가 남아 있는 incoming share를 찾는다. */
export function findActiveIncomingShare(
  shares: LiveShareSummary[],
  participantUserIds: string[],
  now = Date.now(),
): LiveShareSummary | null {
  const participants = new Set(participantUserIds);
  let best: LiveShareSummary | null = null;
  let bestAt = -1;
  for (const share of shares) {
    if (share.isOwner || !participants.has(share.ownerUserId)) continue;
    if (Date.parse(share.expiresAt) <= now) continue;
    const lastPointAt = share.lastPointAt ? Date.parse(share.lastPointAt) : 0;
    const score = Number.isFinite(lastPointAt) ? lastPointAt : 0;
    if (score <= bestAt) continue;
    best = share;
    bestAt = score;
  }
  return best;
}

/** 대화 참여자 중 다른 사람이 최근 위치를 공유 중인 세션을 찾는다. */
export function findLiveIncomingShare(
  shares: LiveShareSummary[],
  participantUserIds: string[],
  now = Date.now(),
): LiveShareSummary | null {
  const active = findActiveIncomingShare(shares, participantUserIds, now);
  if (!active || !active.lastPointAt) return null;
  const lastPointAt = Date.parse(active.lastPointAt);
  if (!Number.isFinite(lastPointAt)) return null;
  return now - lastPointAt <= LIVE_SHARE_FRESH_MS ? active : null;
}

export interface LiveDevice {
  id: string;
  identityPublicKey: string;
  signedPreKeyId?: string | null;
  signedPreKeyPublicKey?: string | null;
  signedPreKeySignature?: string | null;
  oneTimePreKeyId?: string | null;
  oneTimePreKeyPublicKey?: string | null;
}

export interface LiveMember {
  userId: string;
  username: string;
  isOwner: boolean;
  devices: LiveDevice[];
}

export interface LiveShareDetail {
  id: string;
  label: string | null;
  ownerUserId: string;
  isOwner: boolean;
  expiresAt: string;
  revokedAt: string | null;
  viewers: LiveMember[];
}

export interface LivePoint {
  id: string;
  clientPointId: string;
  authorUserId: string;
  authorSigningPublicKey: string;
  ciphertext: string;
  nonce: string;
  signature: string;
  createdAt: string;
  keys: DeviceKeyEnvelope[];
}

export function fetchLiveShares(): Promise<LiveShareSummary[]> {
  return api<{ shares: LiveShareSummary[] }>("/api/location-shares").then(
    (response) => response.shares,
  );
}

export function createLiveShare(input: {
  viewerUserIds: string[];
  ttlMinutes: number;
  label?: string;
}): Promise<{ shareId: string; expiresAt: string }> {
  return api("/api/location-shares", { method: "POST", body: input });
}

export function fetchLiveShare(shareId: string): Promise<LiveShareDetail> {
  return api(`/api/location-shares/${shareId}`);
}

export function revokeLiveShare(shareId: string): Promise<{ revoked: boolean }> {
  return api(`/api/location-shares/${shareId}`, { method: "DELETE" });
}

export function fetchLivePoints(shareId: string, since?: string | null): Promise<LivePoint[]> {
  const query = since ? `?since=${encodeURIComponent(since)}` : "";
  return api<{ points: LivePoint[] }>(`/api/location-shares/${shareId}/points${query}`).then(
    (response) => response.points,
  );
}

/** 위치 1건을 암호화해 올린다. 좌표는 암호문 안에만 들어간다. */
export async function pushLivePoint(input: {
  identity: StoredIdentity;
  shareId: string;
  devices: LiveDevice[];
  location: { lat: number; lng: number; accuracy: number; label?: string };
}): Promise<{ pointId: string; createdAt: string }> {
  if (input.devices.length === 0) throw new Error("공유할 기기가 없습니다.");
  const clientPointId = crypto.randomUUID();
  const plaintext = encodeLocationPayload({
    lat: input.location.lat,
    lng: input.location.lng,
    accuracy: input.location.accuracy,
    at: new Date().toISOString(),
    ...(input.location.label ? { label: input.location.label } : {}),
  });
  const payload = await encryptMessage({
    identity: input.identity,
    conversationId: input.shareId,
    clientMessageId: clientPointId,
    plaintext,
    recipients: input.devices.map((device) => ({
      deviceId: device.id,
      identityPublicKey: device.identityPublicKey,
      signedPreKeyId: device.signedPreKeyId,
      signedPreKeyPublicKey: device.signedPreKeyPublicKey,
      signedPreKeySignature: device.signedPreKeySignature,
      oneTimePreKeyId: device.oneTimePreKeyId,
      oneTimePreKeyPublicKey: device.oneTimePreKeyPublicKey,
    })),
  });
  return api(`/api/location-shares/${input.shareId}/points`, {
    method: "POST",
    body: {
      clientPointId,
      ciphertext: payload.ciphertext,
      nonce: payload.nonce,
      signature: payload.signature,
      keys: payload.keys,
    },
  });
}

/** 이 기기 봉투로 위치 1건을 복호화한다. 봉투가 없으면 null. */
export async function decryptLivePoint(input: {
  identity: StoredIdentity;
  shareId: string;
  deviceId: string;
  point: LivePoint;
}): Promise<LocationPayload | null> {
  const key = input.point.keys.find((item) => item.deviceId === input.deviceId);
  if (!key) return null;
  const plaintext = await decryptMessage({
    identity: input.identity,
    message: {
      conversationId: input.shareId,
      clientMessageId: input.point.clientPointId,
      ciphertext: input.point.ciphertext,
      nonce: input.point.nonce,
      signature: input.point.signature,
      senderSigningPublicKey: input.point.authorSigningPublicKey,
      key,
    },
  });
  return parseLocationPayload(plaintext);
}
