import { and, desc, eq, inArray, isNull, lt, ne, notExists, or, sql } from "drizzle-orm";

import type { Database } from "../db/client.js";
import {
  devices,
  messageDeletions,
  messageKeys,
  messages,
  users,
} from "../db/schema.js";
import { AppError } from "../http/errors.js";
import { toMessageView } from "../http/serializers.js";
import type { MessageView } from "../types/protocol.js";

/**
 * 내 기기끼리 이력 키 공유(옵션, 기본 꺼짐).
 *
 * 서버는 여전히 복호화하지 않는다. 이 대화를 풀 수 있는 내 기기가 콘텐츠 키를
 * 내 다른 활성 기기의 정적 공개키로 다시 포장해 봉투만 추가한다.
 * - 대상은 **같은 사용자의 활성 기기**로 제한한다(다른 사용자에게 확대 금지).
 * - 한 번 보기·sender-key(그룹) 메시지는 공유하지 않는다(별도 프로토콜 필요).
 */
export const MAX_SHARED_ENVELOPES = 20;

export interface SharedEnvelopeInput {
  deviceId: string;
  ephemeralPublicKey: string;
  wrappedKey: string;
  wrapNonce: string;
}

export interface HistoryGapDevice {
  id: string;
  identityPublicKey: string;
}

export interface HistoryGap {
  message: MessageView;
  /** 이 메시지의 봉투가 아직 없는 내 다른 활성 기기. */
  missingDevices: HistoryGapDevice[];
}

export interface HistoryGapPage {
  gaps: HistoryGap[];
  nextCursor: string | null;
}

export async function setHistorySharing(
  db: Database,
  input: { userId: string; enabled: boolean },
): Promise<boolean> {
  await db
    .update(users)
    .set({ shareHistoryAcrossDevices: input.enabled })
    .where(eq(users.id, input.userId));
  return input.enabled;
}

export async function isHistorySharingEnabled(
  db: Database,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ enabled: users.shareHistoryAcrossDevices })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.enabled ?? false;
}
/**
 * 이 기기가 풀 수 있지만 내 다른 활성 기기에는 봉투가 없는 메시지 목록.
 * 공유 가능성이 있는 메시지만(내 봉투 보유·한 번 보기 아님·sender-key 아님) 최신순으로 돌려준다.
 */
export async function listHistoryGaps(
  db: Database,
  input: {
    conversationId: string;
    requesterUserId: string;
    requesterDeviceId: string;
    limit: number;
    before?: string | undefined;
  },
): Promise<HistoryGapPage> {
  const otherDevices = await db
    .select({ id: devices.id, identityPublicKey: devices.identityPublicKey })
    .from(devices)
    .where(
      and(
        eq(devices.userId, input.requesterUserId),
        isNull(devices.revokedAt),
        ne(devices.id, input.requesterDeviceId),
      ),
    )
    .orderBy(devices.createdAt, devices.id);
  if (otherDevices.length === 0) return { gaps: [], nextCursor: null };
  const otherDeviceIds = otherDevices.map((device) => device.id);

  let cursor: { createdAt: Date; id: string } | null = null;
  if (input.before) {
    const [row] = await db
      .select({ createdAt: messages.createdAt, id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.id, input.before),
          eq(messages.conversationId, input.conversationId),
        ),
      )
      .limit(1);
    if (!row) throw AppError.badRequest("INVALID_CURSOR", "Unknown message cursor");
    cursor = row;
  }

  const rows = await db
    .select({ message: messages, key: messageKeys })
    .from(messages)
    .innerJoin(
      messageKeys,
      and(
        eq(messageKeys.messageId, messages.id),
        eq(messageKeys.recipientDeviceId, input.requesterDeviceId),
      ),
    )
    .where(
      and(
        eq(messages.conversationId, input.conversationId),
        // sender-key(그룹) 봉투와 한 번 보기는 공유하지 않는다.
        isNull(messages.senderKeyId),
        eq(messages.viewOnce, false),
        // 내 다른 활성 기기 중 하나라도 이 메시지의 봉투가 없어야 한다.
        sql`exists (
          select 1 from ${devices} peer_device
          where peer_device.user_id = ${input.requesterUserId}
            and peer_device.revoked_at is null
            and peer_device.id <> ${input.requesterDeviceId}
            and not exists (
              select 1 from ${messageKeys} shared_key
              where shared_key.message_id = ${messages.id}
                and shared_key.recipient_device_id = peer_device.id
            )
        )`,
        // 나에게만 삭제한 메시지는 공유하지 않는다.
        notExists(
          db
            .select({ one: sql`1` })
            .from(messageDeletions)
            .where(
              and(
                eq(messageDeletions.messageId, messages.id),
                eq(messageDeletions.userId, input.requesterUserId),
              ),
            ),
        ),
        cursor
          ? or(
              lt(messages.createdAt, cursor.createdAt),
              and(eq(messages.createdAt, cursor.createdAt), lt(messages.id, cursor.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(input.limit + 1);

  const page = rows.slice(0, input.limit);
  const messageIds = page.map((row) => row.message.id);
  const sharedKeys =
    messageIds.length === 0
      ? []
      : await db
          .select({
            messageId: messageKeys.messageId,
            deviceId: messageKeys.recipientDeviceId,
          })
          .from(messageKeys)
          .where(
            and(
              inArray(messageKeys.messageId, messageIds),
              inArray(messageKeys.recipientDeviceId, otherDeviceIds),
            ),
          );
  const sharedByMessage = new Map<string, Set<string>>();
  for (const row of sharedKeys) {
    const set = sharedByMessage.get(row.messageId) ?? new Set<string>();
    set.add(row.deviceId);
    sharedByMessage.set(row.messageId, set);
  }

  const gaps: HistoryGap[] = [];
  for (const row of page) {
    const shared = sharedByMessage.get(row.message.id) ?? new Set<string>();
    const missingDevices = otherDevices
      .filter((device) => !shared.has(device.id))
      .slice(0, MAX_SHARED_ENVELOPES);
    if (missingDevices.length === 0) continue;
    gaps.push({
      message: toMessageView(row.message, row.key),
      missingDevices,
    });
  }

  const hasMore = rows.length > input.limit;
  return {
    gaps,
    nextCursor: hasMore ? (page.at(-1)?.message.id ?? null) : null,
  };
}

/**
 * 기존 메시지에 내 다른 기기의 봉투를 추가한다(정적 v1 봉투만).
 * 검증: 같은 사용자의 활성 기기 · 요청자가 그 메시지를 풀 수 있음 · 한 번 보기/sender-key 아님.
 */
export async function addHistoryEnvelopes(
  db: Database,
  input: {
    conversationId: string;
    messageId: string;
    requesterUserId: string;
    requesterDeviceId: string;
    envelopes: SharedEnvelopeInput[];
  },
): Promise<{ addedDeviceIds: string[] }> {
  if (!(await isHistorySharingEnabled(db, input.requesterUserId))) {
    throw new AppError(
      403,
      "HISTORY_SHARING_DISABLED",
      "History sharing is disabled for this account",
    );
  }

  const [message] = await db
    .select({ viewOnce: messages.viewOnce, senderKeyId: messages.senderKeyId })
    .from(messages)
    .where(
      and(
        eq(messages.id, input.messageId),
        eq(messages.conversationId, input.conversationId),
      ),
    )
    .limit(1);
  if (!message) throw AppError.notFound("MESSAGE_NOT_FOUND", "Message not found");
  if (message.viewOnce) {
    throw AppError.badRequest(
      "HISTORY_SHARING_VIEW_ONCE",
      "View-once messages cannot be shared",
    );
  }
  if (message.senderKeyId) {
    throw AppError.badRequest(
      "HISTORY_SHARING_SENDER_KEY",
      "Sender-key messages cannot be shared as device envelopes",
    );
  }

  // 요청자가 실제로 풀 수 있는 메시지인지 확인한다(봉투 보유).
  const [ownKey] = await db
    .select({ messageId: messageKeys.messageId })
    .from(messageKeys)
    .where(
      and(
        eq(messageKeys.messageId, input.messageId),
        eq(messageKeys.recipientDeviceId, input.requesterDeviceId),
      ),
    )
    .limit(1);
  if (!ownKey) {
    throw new AppError(
      403,
      "NOT_DECRYPTABLE",
      "This device has no envelope for the message",
    );
  }

  const ownDevices = await db
    .select({ id: devices.id })
    .from(devices)
    .where(
      and(
        eq(devices.userId, input.requesterUserId),
        isNull(devices.revokedAt),
        ne(devices.id, input.requesterDeviceId),
      ),
    );
  const allowed = new Set(ownDevices.map((device) => device.id));
  const unique = new Map<string, SharedEnvelopeInput>();
  for (const envelope of input.envelopes) {
    if (!allowed.has(envelope.deviceId)) {
      throw new AppError(
        403,
        "INVALID_TARGET_DEVICE",
        "Envelopes can only target your own active devices",
      );
    }
    unique.set(envelope.deviceId, envelope);
  }
  if (unique.size === 0) {
    throw AppError.badRequest("NO_ENVELOPES", "No envelopes to store");
  }

  const inserted = await db
    .insert(messageKeys)
    .values(
      [...unique.values()].map((envelope) => ({
        messageId: input.messageId,
        recipientDeviceId: envelope.deviceId,
        ephemeralPublicKey: envelope.ephemeralPublicKey,
        ratchetPublicKey: null,
        previousChainLength: null,
        messageNumber: null,
        senderIdentityPublicKey: null,
        signedPreKeyId: null,
        oneTimePreKeyId: null,
        distributionCiphertext: null,
        distributionNonce: null,
        wrappedKey: envelope.wrappedKey,
        wrapNonce: envelope.wrapNonce,
        version: 1,
      })),
    )
    .onConflictDoNothing({
      target: [messageKeys.messageId, messageKeys.recipientDeviceId],
    })
    .returning({ deviceId: messageKeys.recipientDeviceId });

  return { addedDeviceIds: inserted.map((row) => row.deviceId) };
}

