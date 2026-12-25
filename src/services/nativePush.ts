import { and, eq, inArray, isNull } from "drizzle-orm";

import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import {
  devices,
  nativePushTokens,
  type NativePushTokenRow,
} from "../db/schema.js";
import { sendFcmMessage } from "../push/fcm.js";

/**
 * 네이티브(Android) FCM 푸시.
 *
 * - 토큰은 사용자·기기 단위로 저장하고 로그아웃/기기 폐기/계정 삭제 시 삭제한다(FK cascade 포함).
 * - **data 전용** 메시지로 보내고(내용·발신자·파일 정보 없음), 앱이 로컬 알림을 만든다.
 * - `FCM_SERVICE_ACCOUNT` 가 없으면 발송을 건너뛴다(토큰 등록은 받는다).
 */
export type NativePushPlatform = "android" | "ios";

export async function upsertNativePushToken(
  db: Database,
  input: { userId: string; deviceId: string; platform: NativePushPlatform; token: string },
): Promise<NativePushTokenRow> {
  const [row] = await db
    .insert(nativePushTokens)
    .values(input)
    .onConflictDoUpdate({
      target: nativePushTokens.token,
      set: {
        userId: input.userId,
        deviceId: input.deviceId,
        platform: input.platform,
        failureCount: 0,
      },
    })
    .returning();
  if (!row) throw new Error("Failed to store native push token");
  return row;
}

export async function removeNativePushTokensForDevice(
  db: Database,
  deviceId: string,
): Promise<void> {
  await db.delete(nativePushTokens).where(eq(nativePushTokens.deviceId, deviceId));
}

export async function listNativeTokensForDevice(
  db: Database,
  input: { userId: string; deviceId: string },
): Promise<NativePushTokenRow[]> {
  return db
    .select({
      id: nativePushTokens.id,
      userId: nativePushTokens.userId,
      deviceId: nativePushTokens.deviceId,
      platform: nativePushTokens.platform,
      token: nativePushTokens.token,
      createdAt: nativePushTokens.createdAt,
      lastSuccessAt: nativePushTokens.lastSuccessAt,
      failureCount: nativePushTokens.failureCount,
    })
    .from(nativePushTokens)
    .innerJoin(devices, eq(devices.id, nativePushTokens.deviceId))
    .where(
      and(
        eq(nativePushTokens.userId, input.userId),
        eq(nativePushTokens.deviceId, input.deviceId),
        isNull(devices.revokedAt),
      ),
    );
}

export async function hasNativePushToken(
  db: Database,
  input: { userId: string; deviceId: string },
): Promise<boolean> {
  const rows = await listNativeTokensForDevice(db, input);
  return rows.length > 0;
}

/** 사용자의 활성 기기 중 네이티브 푸시 토큰이 등록된 기기 ID 목록. */
export async function nativeTokenDeviceIdsForUser(
  db: Database,
  userId: string,
): Promise<string[]> {
  const rows = await db
    .select({ deviceId: nativePushTokens.deviceId })
    .from(nativePushTokens)
    .innerJoin(devices, eq(devices.id, nativePushTokens.deviceId))
    .where(and(eq(nativePushTokens.userId, userId), isNull(devices.revokedAt)));
  return [...new Set(rows.map((row) => row.deviceId))];
}

async function deliverNativePushes(
  db: Database,
  config: Config,
  tokens: NativePushTokenRow[],
  data: Record<string, string>,
  ttlSeconds: number,
): Promise<void> {
  const fcm = config.fcm;
  if (!fcm) return;
  await Promise.allSettled(
    tokens.map(async (row) => {
      try {
        const result = await sendFcmMessage(fcm, { token: row.token, data, ttlSeconds });
        if (result.unregistered) {
          await db.delete(nativePushTokens).where(eq(nativePushTokens.id, row.id));
          return;
        }
        if (result.status >= 200 && result.status < 300) {
          await db
            .update(nativePushTokens)
            .set({ lastSuccessAt: new Date(), failureCount: 0 })
            .where(eq(nativePushTokens.id, row.id));
          return;
        }
        await db
          .update(nativePushTokens)
          .set({ failureCount: row.failureCount + 1 })
          .where(eq(nativePushTokens.id, row.id));
      } catch (error) {
        // 토큰 원문은 로그에 남기지 않는다.
        console.error(
          JSON.stringify({
            level: "warn",
            event: "native_push_delivery_failed",
            tokenId: row.id,
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }),
  );
}

function callMediaLabel(media: "audio" | "video"): string {
  return media === "video" ? "영상" : "음성";
}

/** 수신(벨) 데이터 메시지. 내용 없이 대화 ID·callId·미디어·발신자 표시명·일반 문구만 담는다. */
export function incomingCallData(input: {
  conversationId: string;
  callId: string;
  media: "audio" | "video";
  callerName?: string;
}): Record<string, string> {
  const callerName = input.callerName?.trim().slice(0, 80);
  return {
    type: "call",
    kind: "incoming",
    title: "OneMoments",
    body: `${callMediaLabel(input.media)} 통화가 걸려왔습니다.`,
    conversationId: input.conversationId,
    callId: input.callId,
    media: input.media,
    ...(callerName ? { callerName } : {}),
    tag: `onemoments-call-${input.conversationId}`,
  };
}

/**
 * 오프라인(WS 미연결) 네이티브 기기를 깨워 수신 통화 알림을 띄운다.
 * 대상은 발신자가 고른 기기 하나로 제한된다.
 */
export async function sendIncomingCallFcm(
  db: Database,
  config: Config,
  input: {
    calleeUserId: string;
    deviceId: string;
    conversationId: string;
    callId: string;
    media: "audio" | "video";
    /** 발신자 계정명(알림 표시용). 없으면 Android가 "알 수 없는 발신자"로 표시한다. */
    callerName?: string;
  },
): Promise<void> {
  const tokens = await listNativeTokensForDevice(db, {
    userId: input.calleeUserId,
    deviceId: input.deviceId,
  });
  if (tokens.length === 0) return;
  const ttlSeconds = Math.max(
    5,
    Math.min(config.pushTtlSeconds, config.calls.ringTimeoutSeconds + 5),
  );
  await deliverNativePushes(
    db,
    config,
    tokens,
    incomingCallData({
      conversationId: input.conversationId,
      callId: input.callId,
      media: input.media,
      ...(input.callerName ? { callerName: input.callerName } : {}),
    }),
    ttlSeconds,
  );
}

/** 다른 기기 처리/부재중 안내 데이터 메시지(로컬 알림 교체·취소용). */
export function callStateData(input: {
  kind: "missed" | "ended";
  reason?: "answered" | "declined";
  conversationId: string;
  callId: string;
  media: "audio" | "video";
}): Record<string, string> {
  const body =
    input.kind === "missed"
      ? `부재중 ${callMediaLabel(input.media)} 통화가 있습니다.`
      : input.reason === "answered"
        ? "다른 기기에서 통화를 받았습니다."
        : "통화가 종료되었습니다.";
  return {
    type: "call",
    kind: input.kind,
    title: "OneMoments",
    body,
    conversationId: input.conversationId,
    callId: input.callId,
    media: input.media,
    tag: `onemoments-call-${input.conversationId}`,
  };
}

export async function sendCallStateFcm(
  db: Database,
  config: Config,
  input: {
    userId: string;
    deviceId: string;
    kind: "missed" | "ended";
    reason?: "answered" | "declined";
    conversationId: string;
    callId: string;
    media: "audio" | "video";
  },
): Promise<void> {
  const tokens = await listNativeTokensForDevice(db, {
    userId: input.userId,
    deviceId: input.deviceId,
  });
  if (tokens.length === 0) return;
  await deliverNativePushes(
    db,
    config,
    tokens,
    callStateData({
      kind: input.kind,
      ...(input.reason ? { reason: input.reason } : {}),
      conversationId: input.conversationId,
      callId: input.callId,
      media: input.media,
    }),
    60,
  );
}

export interface MessageFcmInput {
  conversationId: string;
  messageId: string;
  /** 대화 참여자 사용자 ID(발신자 포함). */
  participantUserIds: string[];
  /** 알림을 음소거한 참여자(제외). */
  mutedUserIds?: string[];
  /** 발신자 계정 — 같은 계정의 다른 기기/구독에도 본인 메시지 알림을 보내지 않는다. */
  senderUserId: string;
  /** 발신 기기 — 그 기기에는 보내지 않는다. */
  senderDeviceId: string;
  /** WS 로 연결된(앱을 보고 있는) 기기 — 앱 안에서 WS 로 표시되므로 제외한다. */
  onlineDeviceIds?: string[];
}

/** 새 메시지 알림 데이터. 내용·발신자·파일 정보 없이 대화 ID·메시지 ID·일반 문구만 담는다. */
export function messageData(input: {
  conversationId: string;
  messageId: string;
}): Record<string, string> {
  return {
    type: "message",
    title: "OneMoments",
    body: "새 메시지가 도착했습니다.",
    conversationId: input.conversationId,
    messageId: input.messageId,
    tag: `onemoments-message-${input.conversationId}`,
  };
}

/**
 * 새 메시지 FCM — 음소거하지 않은 참여자의 **활성 네이티브 기기 중 오프라인(WS 미연결)** 기기로 보낸다.
 *
 * - 발신 기기와 이미 앱을 보고 있는(온라인) 기기는 제외한다(앱 안에서는 WS 로 바로 표시된다).
 * - Web Push(`sendMessagePushes`)와 같은 원칙으로 내용·발신자·파일 정보는 담지 않는다.
 */
export async function sendMessageFcm(
  db: Database,
  config: Config,
  input: MessageFcmInput,
): Promise<void> {
  if (!config.fcm) return;
  const muted = new Set(input.mutedUserIds ?? []);
  const userIds = input.participantUserIds.filter(
    (userId) => userId !== input.senderUserId && !muted.has(userId),
  );
  if (userIds.length === 0) return;

  const tokens = await db
    .select({
      id: nativePushTokens.id,
      userId: nativePushTokens.userId,
      deviceId: nativePushTokens.deviceId,
      platform: nativePushTokens.platform,
      token: nativePushTokens.token,
      createdAt: nativePushTokens.createdAt,
      lastSuccessAt: nativePushTokens.lastSuccessAt,
      failureCount: nativePushTokens.failureCount,
    })
    .from(nativePushTokens)
    .innerJoin(devices, eq(devices.id, nativePushTokens.deviceId))
    .where(and(inArray(nativePushTokens.userId, userIds), isNull(devices.revokedAt)));

  const excluded = new Set([input.senderDeviceId, ...(input.onlineDeviceIds ?? [])]);
  const targets = tokens.filter((row) => !excluded.has(row.deviceId));
  if (targets.length === 0) return;

  await deliverNativePushes(
    db,
    config,
    targets,
    messageData({ conversationId: input.conversationId, messageId: input.messageId }),
    config.pushTtlSeconds,
  );
}

