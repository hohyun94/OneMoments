import { and, eq, inArray, isNull, ne, notInArray } from "drizzle-orm";

import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import {
  devices,
  pushSubscriptions,
  type MessageRow,
  type PushSubscriptionRow,
} from "../db/schema.js";
import { createVapidKeys } from "../push/vapid.js";
import { sendWebPush } from "../push/webPush.js";

export interface UpsertPushSubscriptionInput {
  userId: string;
  deviceId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function upsertPushSubscription(
  db: Database,
  input: UpsertPushSubscriptionInput,
): Promise<PushSubscriptionRow> {
  const [row] = await db
    .insert(pushSubscriptions)
    .values(input)
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId: input.userId,
        deviceId: input.deviceId,
        p256dh: input.p256dh,
        auth: input.auth,
        failureCount: 0,
      },
    })
    .returning();
  if (!row) throw new Error("Failed to store push subscription");
  return row;
}

export async function removePushSubscription(
  db: Database,
  input: { userId: string; deviceId: string; endpoint: string },
): Promise<void> {
  await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, input.userId),
        eq(pushSubscriptions.deviceId, input.deviceId),
        eq(pushSubscriptions.endpoint, input.endpoint),
      ),
    );
}

export async function removePushSubscriptionsForDevice(
  db: Database,
  deviceId: string,
): Promise<void> {
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.deviceId, deviceId));
}

export async function listActiveSubscriptions(
  db: Database,
  input: { userIds: string[]; excludeDeviceId?: string; excludeDeviceIds?: string[] },
): Promise<PushSubscriptionRow[]> {
  if (input.userIds.length === 0) return [];
  const conditions = [
    inArray(pushSubscriptions.userId, input.userIds),
    isNull(devices.revokedAt),
  ];
  if (input.excludeDeviceId) {
    conditions.push(ne(pushSubscriptions.deviceId, input.excludeDeviceId));
  }
  if (input.excludeDeviceIds && input.excludeDeviceIds.length > 0) {
    conditions.push(notInArray(pushSubscriptions.deviceId, input.excludeDeviceIds));
  }

  return db
    .select({
      id: pushSubscriptions.id,
      userId: pushSubscriptions.userId,
      deviceId: pushSubscriptions.deviceId,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
      createdAt: pushSubscriptions.createdAt,
      lastSuccessAt: pushSubscriptions.lastSuccessAt,
      failureCount: pushSubscriptions.failureCount,
    })
    .from(pushSubscriptions)
    .innerJoin(devices, eq(devices.id, pushSubscriptions.deviceId))
    .where(and(...conditions));
}

/** 새 메시지 알림. 본문·발신자·파일 정보는 포함하지 않고 대화 ID만 전달한다. */
export function messagePushPayload(message: MessageRow): Buffer {
  return Buffer.from(
    JSON.stringify({
      type: "message",
      title: "OneMoments",
      body: "새 메시지가 도착했습니다.",
      conversationId: message.conversationId,
      messageId: message.id,
      tag: `onemoments-${message.conversationId}`,
    }),
    "utf8",
  );
}

export interface MissedCallPushInput {
  calleeUserId: string;
  conversationId: string;
  callId: string;
  media: "audio" | "video";
  /** 현재 WS 로 연결된(온라인) 수신 기기 — WS 로 이미 알림을 받았으므로 푸시에서 제외한다. */
  onlineDeviceIds?: string[];
}

/**
 * 부재중 통화 알림.
 *
 * 메시지 알림과 같은 원칙으로 발신자·대화 내용은 담지 않고 대화 ID 와 미디어 종류만 알린다.
 */
export function missedCallPushPayload(input: MissedCallPushInput): Buffer {
  const label = input.media === "video" ? "영상" : "음성";
  return Buffer.from(
    JSON.stringify({
      type: "call",
      title: "OneMoments",
      body: `부재중 ${label} 통화가 있습니다.`,
      conversationId: input.conversationId,
      callId: input.callId,
      media: input.media,
      tag: `onemoments-call-${input.conversationId}`,
    }),
    "utf8",
  );
}

/** 구독 목록으로 암호화 푸시를 보내고, 만료된 구독을 정리한다. */
async function deliverPushes(
  db: Database,
  config: Config,
  subscriptions: PushSubscriptionRow[],
  payload: Buffer,
  options: {
    ttlSeconds?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
  } = {},
): Promise<void> {
  const vapid = createVapidKeys(config);
  if (!vapid) return;
  await Promise.allSettled(
    subscriptions.map(async (subscription) => {
      try {
        const status = await sendWebPush(
          subscription,
          payload,
          vapid,
          options.ttlSeconds ?? config.pushTtlSeconds,
          options.urgency ?? "normal",
        );
        if (status === 404 || status === 410) {
          await db
            .delete(pushSubscriptions)
            .where(eq(pushSubscriptions.id, subscription.id));
          return;
        }
        if (status >= 200 && status < 300) {
          await db
            .update(pushSubscriptions)
            .set({ lastSuccessAt: new Date(), failureCount: 0 })
            .where(eq(pushSubscriptions.id, subscription.id));
          return;
        }
        await db
          .update(pushSubscriptions)
          .set({ failureCount: subscription.failureCount + 1 })
          .where(eq(pushSubscriptions.id, subscription.id));
      } catch (error) {
        // 엔드포인트 원문은 로그에 남기지 않는다.
        console.error(
          JSON.stringify({
            level: "warn",
            event: "push_delivery_failed",
            subscriptionId: subscription.id,
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }),
  );
}

export async function sendMessagePushes(
  db: Database,
  config: Config,
  input: {
    message: MessageRow;
    participantUserIds: string[];
    mutedUserIds?: string[];
    senderDeviceId: string;
  },
): Promise<void> {
  const muted = new Set(input.mutedUserIds ?? []);
  const subscriptions = (
    await listActiveSubscriptions(db, {
      userIds: input.participantUserIds,
      excludeDeviceId: input.senderDeviceId,
    })
  ).filter((subscription) => !muted.has(subscription.userId));
  if (subscriptions.length === 0) return;

  await deliverPushes(db, config, subscriptions, messagePushPayload(input.message));
}

/**
 * 부재중 통화(응답 없이 발신자가 취소·실패) 알림을 수신자의 모든 기기로 보낸다.
 *
 * 수신자가 이미 통화를 받은 경우에는 호출되지 않는다.
 */
export async function sendMissedCallPushes(
  db: Database,
  config: Config,
  input: MissedCallPushInput,
): Promise<void> {
  const subscriptions = await listActiveSubscriptions(db, {
    userIds: [input.calleeUserId],
    excludeDeviceIds: input.onlineDeviceIds ?? [],
  });
  if (subscriptions.length === 0) return;
  await deliverPushes(db, config, subscriptions, missedCallPushPayload(input));
}

export interface IncomingCallPushInput {
  calleeUserId: string;
  conversationId: string;
  callId: string;
  media: "audio" | "video";
}

/**
 * 통화 수신(벨) 알림.
 *
 * **온라인(WS 연결) 기기에는 보내지 않는다**(그 기기들은 WS 초대로 즉시 벨이 울린다).
 * 오프라인·백그라운드 기기만 깨워 알림을 띄운다. payload 에는 대화 ID·callId·미디어·일반 문구만 둔다.
 */
export function incomingCallPushPayload(input: IncomingCallPushInput): Buffer {
  const label = input.media === "video" ? "영상" : "음성";
  return Buffer.from(
    JSON.stringify({
      type: "call",
      kind: "incoming",
      title: "OneMoments",
      body: `${label} 통화가 걸려왔습니다.`,
      conversationId: input.conversationId,
      callId: input.callId,
      media: input.media,
      url: `/c/${input.conversationId}?call=${input.callId}`,
      // 부재중 알림과 같은 tag 를 써서 같은 대화의 통화 알림이 겹치지 않게 한다.
      tag: `onemoments-call-${input.conversationId}`,
    }),
    "utf8",
  );
}

export async function sendIncomingCallPushes(
  db: Database,
  config: Config,
  input: IncomingCallPushInput & { onlineDeviceIds?: string[] },
): Promise<void> {
  const subscriptions = await listActiveSubscriptions(db, {
    userIds: [input.calleeUserId],
    excludeDeviceIds: input.onlineDeviceIds ?? [],
  });
  if (subscriptions.length === 0) return;
  // 벨이 울리는 동안만 의미가 있으므로 링 타임아웃+여유를 TTL 로 두고, 즉시 전달을 위해 high 우선순위를 쓴다.
  const ttlSeconds = Math.max(
    5,
    Math.min(config.pushTtlSeconds, config.calls.ringTimeoutSeconds + 5),
  );
  await deliverPushes(db, config, subscriptions, incomingCallPushPayload(input), {
    ttlSeconds,
    urgency: "high",
  });
}

export interface CallDismissedPushInput {
  calleeUserId: string;
  conversationId: string;
  callId: string;
  media: "audio" | "video";
  reason: "answered" | "declined";
}

/**
 * 통화가 다른 기기에서 처리되었을 때 **오프라인 기기**의 수신 알림을 정리한다.
 * 같은 tag 를 써서 "통화가 걸려왔습니다" 알림을 조용한 안내로 교체한다(벨·진동 없음).
 */
export function callDismissedPushPayload(input: CallDismissedPushInput): Buffer {
  return Buffer.from(
    JSON.stringify({
      type: "call",
      kind: "ended",
      title: "OneMoments",
      body:
        input.reason === "answered"
          ? "다른 기기에서 통화를 받았습니다."
          : "통화가 종료되었습니다.",
      conversationId: input.conversationId,
      callId: input.callId,
      media: input.media,
      url: `/c/${input.conversationId}?call=${input.callId}`,
      tag: `onemoments-call-${input.conversationId}`,
    }),
    "utf8",
  );
}

export async function sendCallDismissedPushes(
  db: Database,
  config: Config,
  input: CallDismissedPushInput & { onlineDeviceIds?: string[] },
): Promise<void> {
  const subscriptions = await listActiveSubscriptions(db, {
    userIds: [input.calleeUserId],
    excludeDeviceIds: input.onlineDeviceIds ?? [],
  });
  if (subscriptions.length === 0) return;
  await deliverPushes(db, config, subscriptions, callDismissedPushPayload(input));
}

export interface NewDeviceLoginPushInput {
  userId: string;
  /** 방금 로그인한 기기 — 알림 대상에서 제외한다. */
  newDeviceId: string;
  deviceName: string;
  platform: string;
}

/**
 * 새 기기 로그인 알림.
 *
 * 본문·대화 정보는 담지 않고 기기 이름(사용자가 붙인 값)만 알린다.
 * 알림을 누르면 기기 관리 화면(`/devices`)으로 이동해 바로 폐기할 수 있다.
 */
export function newDeviceLoginPushPayload(input: NewDeviceLoginPushInput): Buffer {
  const name = input.deviceName.trim().slice(0, 40) || input.platform || "알 수 없는 기기";
  return Buffer.from(
    JSON.stringify({
      type: "security",
      title: "OneMoments",
      body: `새 기기에서 로그인했습니다: ${name}`,
      tag: "onemoments-security",
      url: "/devices",
    }),
    "utf8",
  );
}

/** 새 기기 로그인 시 사용자의 **다른** 기기로 보안 알림을 보낸다. */
export async function sendNewDeviceLoginPushes(
  db: Database,
  config: Config,
  input: NewDeviceLoginPushInput,
): Promise<void> {
  const subscriptions = await listActiveSubscriptions(db, {
    userIds: [input.userId],
    excludeDeviceId: input.newDeviceId,
  });
  if (subscriptions.length === 0) return;
  await deliverPushes(db, config, subscriptions, newDeviceLoginPushPayload(input));
}
