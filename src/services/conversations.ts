import { and, eq, gte, inArray, isNotNull, isNull, ne, notExists, sql } from "drizzle-orm";

import type { Database } from "../db/client.js";
import {
  conversationParticipants,
  conversationReads,
  conversations,
  deviceOneTimePreKeys,
  devices,
  messageDeletions,
  messageReads,
  messages,
  userBlocks,
  userFavorites,
  users,
  type ConversationRow,
  type ParticipantRow,
  type UserRow,
} from "../db/schema.js";
import { AppError } from "../http/errors.js";
import { toConversationSummary } from "../http/serializers.js";
import type { ConversationSummary, DevicePlatform } from "../types/protocol.js";
import { isBlockedBetween } from "./contacts.js";
import { countMissedCallsByConversation } from "./calls.js";

export interface ConversationContext {
  conversation: ConversationRow;
  participant: ParticipantRow;
  peer: UserRow | null;
}

/** 그룹 최대 인원(생성자 포함). 기기 수가 MAX_ENVELOPES 를 넘지 않도록 보수적으로 제한한다. */
export const MAX_GROUP_MEMBERS = 20;

async function participantCount(db: Database, conversationId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(conversationParticipants)
    .where(eq(conversationParticipants.conversationId, conversationId));
  return row?.count ?? 0;
}

async function findDirectConversation(
  db: Database,
  userIds: [string, string],
): Promise<ConversationRow | null> {
  const candidates = await db
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(
      conversationParticipants,
      eq(conversationParticipants.conversationId, conversations.id),
    )
    .where(
      and(
        eq(conversations.kind, "direct"),
        inArray(conversationParticipants.userId, userIds),
      ),
    )
    .groupBy(conversations.id)
    .having(sql`count(*) = 2`);

  for (const candidate of candidates) {
    if ((await participantCount(db, candidate.id)) !== 2) continue;
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, candidate.id))
      .limit(1);
    if (conversation) return conversation;
  }
  return null;
}

export async function findOrCreateDirectConversation(
  db: Database,
  input: { creatorUserId: string; peerUserId: string },
): Promise<{ conversation: ConversationRow; created: boolean }> {
  if (input.creatorUserId === input.peerUserId) {
    throw AppError.badRequest("CANNOT_MESSAGE_SELF", "You cannot start a conversation with yourself");
  }

  const [peer] = await db
    .select()
    .from(users)
    .where(eq(users.id, input.peerUserId))
    .limit(1);
  if (!peer || peer.deletedAt !== null) {
    throw AppError.notFound("USER_NOT_FOUND", "User not found");
  }
  if (await isBlockedBetween(db, input.creatorUserId, input.peerUserId)) {
    throw new AppError(403, "USER_BLOCKED", "This user cannot be messaged right now");
  }

  const existing = await findDirectConversation(db, [
    input.creatorUserId,
    input.peerUserId,
  ]);
  if (existing) {
    // 숨겨 둔 대화를 다시 열면 목록에 나타난다.
    await db
      .update(conversationParticipants)
      .set({ hiddenAt: null })
      .where(
        and(
          eq(conversationParticipants.conversationId, existing.id),
          eq(conversationParticipants.userId, input.creatorUserId),
        ),
      );
    return { conversation: existing, created: false };
  }

  const conversation = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(conversations)
      .values({ kind: "direct" })
      .returning();
    if (!created) throw new Error("Failed to insert conversation");
    await tx.insert(conversationParticipants).values([
      { conversationId: created.id, userId: input.creatorUserId },
      { conversationId: created.id, userId: input.peerUserId },
    ]);
    return created;
  });

  return { conversation, created: true };
}

export async function requireParticipant(
  db: Database,
  input: { conversationId: string; userId: string },
): Promise<ConversationContext> {
  const [row] = await db
    .select({ conversation: conversations, participant: conversationParticipants })
    .from(conversationParticipants)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationParticipants.conversationId),
    )
    .where(
      and(
        eq(conversationParticipants.conversationId, input.conversationId),
        eq(conversationParticipants.userId, input.userId),
      ),
    )
    .limit(1);

  // 비참여자에게 대화 존재 여부를 노출하지 않는다.
  if (!row) throw AppError.notFound("CONVERSATION_NOT_FOUND", "Conversation not found");

  let peer: UserRow | null = null;
  if (row.conversation.kind === "direct") {
    const [peerRow] = await db
      .select({ user: users })
      .from(conversationParticipants)
      .innerJoin(users, eq(users.id, conversationParticipants.userId))
      .where(
        and(
          eq(conversationParticipants.conversationId, input.conversationId),
          ne(conversationParticipants.userId, input.userId),
        ),
      )
      .limit(1);
    if (!peerRow) throw AppError.conflict("INVALID_CONVERSATION", "Conversation has no peer");
    peer = peerRow.user;
  }

  return { conversation: row.conversation, participant: row.participant, peer };
}

/** 나를 제외한 참여자(그룹 포함)를 가져온다. */
async function listConversationMembers(
  db: Database,
  conversationId: string,
  excludeUserId: string,
): Promise<UserRow[]> {
  const rows = await db
    .select({ user: users })
    .from(conversationParticipants)
    .innerJoin(users, eq(users.id, conversationParticipants.userId))
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        ne(conversationParticipants.userId, excludeUserId),
      ),
    )
    .orderBy(users.createdAt, users.id);
  return rows.map((row) => row.user);
}

function normalizeGroupName(name: string): string {
  return name.trim();
}

function normalizeMemberIds(creatorUserId: string, memberUserIds: string[]): string[] {
  const unique = [...new Set(memberUserIds)];
  if (unique.length === 0 || unique.length > MAX_GROUP_MEMBERS - 1) {
    throw AppError.badRequest(
      "INVALID_GROUP_MEMBERS",
      `A group needs between 1 and ${MAX_GROUP_MEMBERS - 1} members`,
    );
  }
  if (unique.includes(creatorUserId)) {
    throw AppError.badRequest("INVALID_GROUP_MEMBERS", "You are already a participant");
  }
  return unique;
}

async function assertActiveUsers(db: Database, userIds: string[]): Promise<void> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, userIds), isNull(users.deletedAt)));
  if (rows.length !== userIds.length) {
    throw AppError.badRequest("USER_NOT_FOUND", "One or more users were not found");
  }
}

export async function createGroupConversation(
  db: Database,
  input: { creatorUserId: string; name: string; memberUserIds: string[] },
): Promise<ConversationRow> {
  const memberIds = normalizeMemberIds(input.creatorUserId, input.memberUserIds);
  await assertActiveUsers(db, memberIds);

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(conversations)
      .values({ kind: "group", name: normalizeGroupName(input.name) })
      .returning();
    if (!created) throw new Error("Failed to insert conversation");
    await tx.insert(conversationParticipants).values([
      { conversationId: created.id, userId: input.creatorUserId, role: "owner" },
      ...memberIds.map((userId) => ({
        conversationId: created.id,
        userId,
        role: "member",
      })),
    ]);
    return created;
  });
}

/** 그룹 owner만 참여자 추가·이름 변경을 할 수 있다. */
export async function requireGroupAdmin(
  db: Database,
  input: { conversationId: string; userId: string },
): Promise<ConversationContext> {
  const context = await requireParticipant(db, input);
  if (context.conversation.kind !== "group") {
    throw AppError.badRequest("NOT_GROUP_CONVERSATION", "Only group conversations have an owner");
  }
  if (context.participant.role !== "owner") {
    throw AppError.forbidden("Only the group owner can perform this action");
  }
  return context;
}

/** 그룹에 참여자를 추가한다. 이미 참여 중인 사용자는 무시한다(멱등). */
export async function addGroupMembers(
  db: Database,
  input: { conversationId: string; requesterUserId: string; userIds: string[] },
): Promise<{ conversation: ConversationRow; added: number }> {
  const context = await requireGroupAdmin(db, {
    conversationId: input.conversationId,
    userId: input.requesterUserId,
  });

  const unique = [...new Set(input.userIds)];
  if (unique.includes(input.requesterUserId)) {
    throw AppError.badRequest("INVALID_GROUP_MEMBERS", "You are already a participant");
  }

  const current = await listParticipantUserIds(db, input.conversationId);
  const existing = new Set(current);
  const toAdd = unique.filter((userId) => !existing.has(userId));
  if (toAdd.length === 0) return { conversation: context.conversation, added: 0 };
  if (current.length + toAdd.length > MAX_GROUP_MEMBERS) {
    throw AppError.conflict(
      "GROUP_FULL",
      `A group can have at most ${MAX_GROUP_MEMBERS} members`,
    );
  }
  await assertActiveUsers(db, toAdd);

  await db
    .insert(conversationParticipants)
    .values(toAdd.map((userId) => ({ conversationId: input.conversationId, userId })))
    .onConflictDoNothing();

  return { conversation: context.conversation, added: toAdd.length };
}

async function unreadCountFor(
  db: Database,
  input: { conversationId: string; userId: string; joinedAt: Date },
): Promise<number> {
  const [read] = await db
    .select({
      messageId: conversationReads.lastReadMessageId,
      updatedAt: conversationReads.updatedAt,
    })
    .from(conversationReads)
    .where(
      and(
        eq(conversationReads.conversationId, input.conversationId),
        eq(conversationReads.userId, input.userId),
      ),
    )
    .limit(1);

  const conditions = [
    eq(messages.conversationId, input.conversationId),
    ne(messages.senderUserId, input.userId),
    eq(messages.kind, "text"),
    // 나에게만 삭제한 메시지는 읽지 않은 수에서 제외한다.
    notExists(
      db
        .select({ one: sql`1` })
        .from(messageDeletions)
        .where(
          and(
            eq(messageDeletions.messageId, messages.id),
            eq(messageDeletions.userId, input.userId),
          ),
        ),
    ),
  ];
  let hasCursor = false;
  if (read) {
    const cursorCreatedAt = db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(eq(messages.id, read.messageId));
    conditions.push(
      sql`(${messages.createdAt} > (${cursorCreatedAt}) or (${messages.createdAt} = (${cursorCreatedAt}) and ${messages.id} > ${read.messageId}))`,
    );
    hasCursor = true;
  }
  if (!hasCursor) {
    conditions.push(gte(messages.createdAt, input.joinedAt));
  }

  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(...conditions));
  return row?.count ?? 0;
}

export async function markConversationRead(
  db: Database,
  input: { conversationId: string; userId: string; messageId: string },
): Promise<void> {
  const [message] = await db
    .select({ id: messages.id, createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.id, input.messageId),
        eq(messages.conversationId, input.conversationId),
      ),
    )
    .limit(1);
  if (!message) {
    throw AppError.badRequest("INVALID_MESSAGE", "Message does not belong to this conversation");
  }

  const [existing] = await db
    .select({ messageId: conversationReads.lastReadMessageId })
    .from(conversationReads)
    .where(
      and(
        eq(conversationReads.conversationId, input.conversationId),
        eq(conversationReads.userId, input.userId),
      ),
    )
    .limit(1);
  if (existing) {
    const [cursor] = await db
      .select({ id: messages.id, createdAt: messages.createdAt })
      .from(messages)
      .where(eq(messages.id, existing.messageId))
      .limit(1);
    if (
      cursor &&
      (cursor.createdAt > message.createdAt ||
        (cursor.createdAt.getTime() === message.createdAt.getTime() &&
          cursor.id >= message.id))
    ) {
      return;
    }
  }

  await db.transaction(async (tx) => {
    const [participant] = await tx
      .select({ userId: conversationParticipants.userId })
      .from(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, input.conversationId),
          eq(conversationParticipants.userId, input.userId),
        ),
      )
      .limit(1);
    if (!participant) {
      throw AppError.notFound("CONVERSATION_NOT_FOUND", "Conversation not found");
    }

    // 커서까지의 메시지에 대해 읽은 시각을 남긴다(이미 있으면 최초 시각 유지).
    // 참여 이전 메시지와 내가 보낸 메시지는 읽음 대상이 아니다.
    // created_at 은 DB 정밀도(마이크로초)로 비교해야 커서 메시지가 누락되지 않는다.
    const readAt = new Date();
    await tx.execute(sql`
      with cursor as (
        select "created_at" from ${messages} where "id" = ${input.messageId}::uuid
      )
      insert into ${messageReads} ("message_id", "user_id", "read_at")
      select m."id", ${input.userId}::uuid, ${readAt}
      from ${messages} as m, cursor
      where m."conversation_id" = ${input.conversationId}::uuid
        and m."sender_user_id" <> ${input.userId}::uuid
        and m."created_at" >= (
          select cp."joined_at"
          from ${conversationParticipants} as cp
          where cp."conversation_id" = ${input.conversationId}::uuid
            and cp."user_id" = ${input.userId}::uuid
        )
        and (
          m."created_at" < cursor."created_at"
          or (
            m."created_at" = cursor."created_at"
            and m."id" <= ${input.messageId}::uuid
          )
        )
      on conflict ("message_id", "user_id") do nothing
    `);

    await tx
      .insert(conversationReads)
      .values({
        conversationId: input.conversationId,
        userId: input.userId,
        lastReadMessageId: input.messageId,
        updatedAt: readAt,
      })
      .onConflictDoUpdate({
        target: [conversationReads.conversationId, conversationReads.userId],
        set: { lastReadMessageId: input.messageId, updatedAt: readAt },
      });
  });
}

export interface ConversationReadReceipt {
  userId: string;
  lastReadMessageId: string;
  readAt: Date;
  updatedAt: Date;
}

/** 현재 참여자들의 읽음 커서. readAt은 커서 메시지의 작성 시각이다. */
export async function listConversationReadReceipts(
  db: Database,
  conversationId: string,
): Promise<ConversationReadReceipt[]> {
  return db
    .select({
      userId: conversationReads.userId,
      lastReadMessageId: conversationReads.lastReadMessageId,
      readAt: messages.createdAt,
      updatedAt: conversationReads.updatedAt,
    })
    .from(conversationReads)
    .innerJoin(messages, eq(messages.id, conversationReads.lastReadMessageId))
    .innerJoin(
      conversationParticipants,
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, conversationReads.userId),
      ),
    )
    .where(eq(conversationReads.conversationId, conversationId));
}

async function lastMessageAt(
  db: Database,
  conversationId: string,
  userId: string,
): Promise<Date | string | null> {
  const [row] = await db
    .select({ lastMessageAt: sql<Date | string | null>`max(${messages.createdAt})` })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.kind, "text"),
        notExists(
          db
            .select({ one: sql`1` })
            .from(messageDeletions)
            .where(
              and(
                eq(messageDeletions.messageId, messages.id),
                eq(messageDeletions.userId, userId),
              ),
            ),
        ),
      ),
    );
  return row?.lastMessageAt ?? null;
}

/** 1:1 상대와의 즐겨찾기/차단 상태. */
async function directRelation(
  db: Database,
  userId: string,
  peerUserId: string | null,
): Promise<{ favorite: boolean; blocked: "me" | "peer" | null }> {
  if (!peerUserId) return { favorite: false, blocked: null };
  const [favorite] = await db
    .select({ userId: userFavorites.userId })
    .from(userFavorites)
    .where(
      and(
        eq(userFavorites.userId, userId),
        eq(userFavorites.favoriteUserId, peerUserId),
      ),
    )
    .limit(1);
  const [blockedByMe] = await db
    .select({ blockerUserId: userBlocks.blockerUserId })
    .from(userBlocks)
    .where(
      and(
        eq(userBlocks.blockerUserId, userId),
        eq(userBlocks.blockedUserId, peerUserId),
      ),
    )
    .limit(1);
  const [blockedMe] = await db
    .select({ blockerUserId: userBlocks.blockerUserId })
    .from(userBlocks)
    .where(
      and(
        eq(userBlocks.blockerUserId, peerUserId),
        eq(userBlocks.blockedUserId, userId),
      ),
    )
    .limit(1);
  return {
    favorite: Boolean(favorite),
    blocked: blockedByMe ? "me" : blockedMe ? "peer" : null,
  };
}

/** 대화 요약을 조회하는 시점의 뷰어 옵션. */
export interface ConversationViewOptions {
  /**
   * 관리자(ADMIN_USERNAMES)가 조회할 때 상대의 마지막 접속 시각을
   * 옵트인 공개 설정과 무관하게 메타데이터로 내려준다.
   */
  revealPeerLastSeen?: boolean;
}

export async function getConversationSummary(
  db: Database,
  context: ConversationContext,
  options: ConversationViewOptions = {},
): Promise<ConversationSummary> {
  const members = await listConversationMembers(
    db,
    context.conversation.id,
    context.participant.userId,
  );
  const relation = await directRelation(
    db,
    context.participant.userId,
    context.conversation.kind === "direct" ? (context.peer?.id ?? null) : null,
  );
  return toConversationSummary(
    context.conversation,
    members,
    context.peer,
    members.length + 1,
    context.participant.mutedAt !== null,
    context.participant.role === "owner",
    await unreadCountFor(db, {
      conversationId: context.conversation.id,
      userId: context.participant.userId,
      joinedAt: context.participant.joinedAt,
    }),
    await lastMessageAt(db, context.conversation.id, context.participant.userId),
    relation.favorite,
    relation.blocked,
    0,
    options.revealPeerLastSeen ?? false,
  );
}

export async function listConversations(
  db: Database,
  userId: string,
  options: ConversationViewOptions = {},
): Promise<ConversationSummary[]> {
  const rows = await db
    .select({ conversation: conversations, participant: conversationParticipants })
    .from(conversationParticipants)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationParticipants.conversationId),
    )
    .where(
      and(
        eq(conversationParticipants.userId, userId),
        isNull(conversationParticipants.hiddenAt),
      ),
    );

  if (rows.length === 0) return [];
  const conversationIds = rows.map((row) => row.conversation.id);

  const [participants, lastMessages, missedCounts] = await Promise.all([
    db
      .select({
        conversationId: conversationParticipants.conversationId,
        user: users,
      })
      .from(conversationParticipants)
      .innerJoin(users, eq(users.id, conversationParticipants.userId))
      .where(
        and(
          inArray(conversationParticipants.conversationId, conversationIds),
          ne(conversationParticipants.userId, userId),
        ),
      )
      .orderBy(users.createdAt, users.id),
    db
      .select({
        conversationId: messages.conversationId,
        lastMessageAt: sql<Date | string | null>`max(${messages.createdAt})`,
      })
      .from(messages)
      .where(
        and(
          inArray(messages.conversationId, conversationIds),
          eq(messages.kind, "text"),
          notExists(
            db
              .select({ one: sql`1` })
              .from(messageDeletions)
              .where(
                and(
                  eq(messageDeletions.messageId, messages.id),
                  eq(messageDeletions.userId, userId),
                ),
              ),
          ),
        ),
      )
      .groupBy(messages.conversationId),
    countMissedCallsByConversation(db, { conversationIds, userId }),
  ]);

  const membersByConversation = new Map<string, UserRow[]>();
  for (const row of participants) {
    const list = membersByConversation.get(row.conversationId) ?? [];
    list.push(row.user);
    membersByConversation.set(row.conversationId, list);
  }
  const lastByConversation = new Map(
    lastMessages.map((row) => [row.conversationId, row.lastMessageAt]),
  );

  const summaries: ConversationSummary[] = [];
  for (const row of rows) {
    const members = membersByConversation.get(row.conversation.id) ?? [];
    if (members.length === 0 && row.conversation.kind === "direct") continue;
    const peer = row.conversation.kind === "direct" ? (members[0] ?? null) : null;
    if (row.conversation.kind === "direct" && !peer) continue;
    const relation = await directRelation(
      db,
      userId,
      row.conversation.kind === "direct" ? (peer?.id ?? null) : null,
    );
    summaries.push(
      toConversationSummary(
        row.conversation,
        members,
        peer,
        members.length + 1,
        row.participant.mutedAt !== null,
        row.participant.role === "owner",
        await unreadCountFor(db, {
          conversationId: row.conversation.id,
          userId,
          joinedAt: row.participant.joinedAt,
        }),
        lastByConversation.get(row.conversation.id) ?? null,
        relation.favorite,
        relation.blocked,
        missedCounts.get(row.conversation.id) ?? 0,
        options.revealPeerLastSeen ?? false,
      ),
    );
  }

  return summaries.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    const left = a.lastMessageAt ?? a.createdAt;
    const right = b.lastMessageAt ?? b.createdAt;
    return right.localeCompare(left);
  });
}

export interface ActiveDeviceKey {
  id: string;
  userId: string;
  /** 대화 참여자에게만 노출하는 기기 이름(클라이언트 신고 메타데이터, 암호화 대상 아님). */
  name: string;
  /** 클라이언트 신고 플랫폼. 위조 가능하므로 보안 판단에 쓰지 않는다. */
  platform: DevicePlatform;
  identityPublicKey: string;
  signingPublicKey: string;
  signedPreKeyId: string | null;
  signedPreKeyPublicKey: string | null;
  signedPreKeySignature: string | null;
  oneTimePreKeyId: string | null;
  oneTimePreKeyPublicKey: string | null;
}

export async function listParticipantUserIds(
  db: Database,
  conversationId: string,
): Promise<string[]> {
  const rows = await db
    .select({ userId: conversationParticipants.userId })
    .from(conversationParticipants)
    .where(eq(conversationParticipants.conversationId, conversationId));
  return rows.map((row) => row.userId);
}

/** 암호화 대상: 두 참여자의 활성 기기 전체(발신자 자신의 다른 기기 포함). */
export async function listActiveDeviceKeys(
  db: Database,
  conversationId: string,
): Promise<ActiveDeviceKey[]> {
  const participants = await db
    .select({ userId: conversationParticipants.userId })
    .from(conversationParticipants)
    .where(eq(conversationParticipants.conversationId, conversationId));
  const userIds = participants.map((row) => row.userId);
  if (userIds.length === 0) return [];

  return db
    .select({
      id: devices.id,
      userId: devices.userId,
      name: devices.name,
      platform: devices.platform,
      identityPublicKey: devices.identityPublicKey,
      signingPublicKey: devices.signingPublicKey,
      signedPreKeyId: devices.signedPreKeyId,
      signedPreKeyPublicKey: devices.signedPreKeyPublicKey,
      signedPreKeySignature: devices.signedPreKeySignature,
    })
    .from(devices)
    .where(and(inArray(devices.userId, userIds), isNull(devices.revokedAt)))
    .orderBy(devices.createdAt, devices.id)
    .then(async (activeDevices) => {
      if (activeDevices.length === 0) return [];
      const preKeys = await db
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
              activeDevices.map((device) => device.id),
            ),
            isNull(deviceOneTimePreKeys.usedAt),
          ),
        )
        .orderBy(deviceOneTimePreKeys.createdAt, deviceOneTimePreKeys.keyId);
      const firstPreKey = new Map<string, { keyId: string; publicKey: string }>();
      for (const preKey of preKeys) {
        if (!firstPreKey.has(preKey.deviceId)) firstPreKey.set(preKey.deviceId, preKey);
      }
      return activeDevices.map((device) => {
        const preKey = firstPreKey.get(device.id);
        return {
          ...device,
          oneTimePreKeyId: preKey?.keyId ?? null,
          oneTimePreKeyPublicKey: preKey?.publicKey ?? null,
        };
      });
    });
}

export async function isParticipant(
  db: Database,
  input: { conversationId: string; userId: string },
): Promise<boolean> {
  const [row] = await db
    .select({ conversationId: conversationParticipants.conversationId })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, input.conversationId),
        eq(conversationParticipants.userId, input.userId),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * 1:1 음성 통화 대상 검증.
 *
 * - 대화가 존재하고 요청자가 참여자여야 한다(없으면 404 로 존재 여부도 숨긴다).
 * - 그룹 대화는 v1 통화 범위가 아니므로 400.
 * - 참여자가 정확히 2명일 때만 통화를 허용하고, 상대 사용자 ID 를 돌려준다.
 */
export async function requireDirectCallPeer(
  db: Database,
  input: { conversationId: string; userId: string },
): Promise<{ participantUserIds: string[]; peerUserId: string }> {
  const [conversation] = await db
    .select({ kind: conversations.kind })
    .from(conversations)
    .where(eq(conversations.id, input.conversationId))
    .limit(1);
  if (!conversation) {
    throw AppError.notFound("CONVERSATION_NOT_FOUND", "Conversation not found");
  }
  const participantUserIds = await listParticipantUserIds(db, input.conversationId);
  if (!participantUserIds.includes(input.userId)) {
    throw AppError.notFound("CONVERSATION_NOT_FOUND", "Conversation not found");
  }
  if (conversation.kind !== "direct" || participantUserIds.length !== 2) {
    throw AppError.badRequest(
      "CALL_REQUIRES_DIRECT",
      "Voice calls are only available in 1:1 conversations",
    );
  }
  const peerUserId = participantUserIds.find((userId) => userId !== input.userId);
  if (!peerUserId) {
    throw AppError.badRequest("CALL_REQUIRES_DIRECT", "Conversation has no peer to call");
  }
  return { participantUserIds, peerUserId };
}

export async function setConversationMuted(
  db: Database,
  input: { conversationId: string; userId: string; muted: boolean },
): Promise<boolean> {
  const [row] = await db
    .update(conversationParticipants)
    .set({ mutedAt: input.muted ? new Date() : null })
    .where(
      and(
        eq(conversationParticipants.conversationId, input.conversationId),
        eq(conversationParticipants.userId, input.userId),
      ),
    )
    .returning({ mutedAt: conversationParticipants.mutedAt });
  if (!row) throw AppError.notFound("CONVERSATION_NOT_FOUND", "Conversation not found");
  return row.mutedAt !== null;
}

export async function listMutedParticipantUserIds(
  db: Database,
  conversationId: string,
): Promise<string[]> {
  const rows = await db
    .select({ userId: conversationParticipants.userId })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        isNotNull(conversationParticipants.mutedAt),
      ),
    );
  return rows.map((row) => row.userId);
}

/** 그룹 이름 변경. 참여자만 가능하다. */
export async function renameGroup(
  db: Database,
  input: { conversationId: string; userId: string; name: string },
): Promise<ConversationRow> {
  await requireGroupAdmin(db, {
    conversationId: input.conversationId,
    userId: input.userId,
  });
  const [updated] = await db
    .update(conversations)
    .set({ name: normalizeGroupName(input.name) })
    .where(eq(conversations.id, input.conversationId))
    .returning();
  if (!updated) throw AppError.notFound("CONVERSATION_NOT_FOUND", "Conversation not found");
  return updated;
}

/** 대화별 자동 삭제 설정. 그룹은 owner만, 1:1은 참여자 누구나 변경할 수 있다. */
export async function setConversationAutoDelete(
  db: Database,
  input: {
    conversationId: string;
    userId: string;
    seconds: number | null;
    revealPeerLastSeen?: boolean;
  },
): Promise<ConversationSummary> {
  const context = await requireParticipant(db, input);
  if (context.conversation.kind === "group" && context.participant.role !== "owner") {
    throw AppError.forbidden("Only the group owner can change this setting");
  }
  const [conversation] = await db
    .update(conversations)
    .set({ autoDeleteAfterReadSeconds: input.seconds })
    .where(eq(conversations.id, input.conversationId))
    .returning();
  if (!conversation) {
    throw AppError.notFound("CONVERSATION_NOT_FOUND", "Conversation not found");
  }
  return getConversationSummary(
    db,
    { ...context, conversation },
    { revealPeerLastSeen: input.revealPeerLastSeen },
  );
}

/** 그룹 나가기. 마지막 참여자가 나가면 대화와 메시지를 삭제한다. */
export async function leaveGroup(
  db: Database,
  input: { conversationId: string; userId: string },
): Promise<{ deleted: boolean }> {
  const context = await requireParticipant(db, {
    conversationId: input.conversationId,
    userId: input.userId,
  });
  if (context.conversation.kind !== "group") {
    throw AppError.badRequest("NOT_GROUP_CONVERSATION", "Only group conversations can be left");
  }
  const wasOwner = context.participant.role === "owner";

  return db.transaction(async (tx) => {
    await tx
      .delete(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, input.conversationId),
          eq(conversationParticipants.userId, input.userId),
        ),
      );
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(conversationParticipants)
      .where(eq(conversationParticipants.conversationId, input.conversationId));
    if ((row?.count ?? 0) === 0) {
      await tx.delete(conversations).where(eq(conversations.id, input.conversationId));
      return { deleted: true };
    }
    if (wasOwner) {
      const [nextOwner] = await tx
        .select({ userId: conversationParticipants.userId })
        .from(conversationParticipants)
        .where(eq(conversationParticipants.conversationId, input.conversationId))
        .orderBy(conversationParticipants.joinedAt, conversationParticipants.userId)
        .limit(1);
      if (nextOwner) {
        await tx
          .update(conversationParticipants)
          .set({ role: "owner" })
          .where(
            and(
              eq(conversationParticipants.conversationId, input.conversationId),
              eq(conversationParticipants.userId, nextOwner.userId),
            ),
          );
      }
    }
    return { deleted: false };
  });
}

export async function hideConversation(
  db: Database,
  input: { conversationId: string; userId: string },
): Promise<void> {
  await db
    .update(conversationParticipants)
    .set({ hiddenAt: new Date() })
    .where(
      and(
        eq(conversationParticipants.conversationId, input.conversationId),
        eq(conversationParticipants.userId, input.userId),
      ),
    );
}

export async function unhideConversation(
  db: Database,
  input: { conversationId: string; userId: string },
): Promise<void> {
  await db
    .update(conversationParticipants)
    .set({ hiddenAt: null })
    .where(
      and(
        eq(conversationParticipants.conversationId, input.conversationId),
        eq(conversationParticipants.userId, input.userId),
      ),
    );
}
