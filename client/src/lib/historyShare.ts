/**
 * 내 기기끼리 이력 공유(옵션, 기본 꺼짐).
 *
 * 새 기기는 생기기 전 메시지의 봉투가 없어 과거 이력을 복호화할 수 없다.
 * 이 옵션이 켜져 있으면, 이력을 풀 수 있는 **내 다른 기기**가 콘텐츠 키를
 * 대상 기기의 정적 공개키로 다시 포장해 봉투만 추가한다. 서버는 키를 모른다.
 */
import type { MessageView } from "../types.ts";
import { api } from "./api.ts";
import {
  exportMessageContentKey,
  wrapContentKeyForDevice,
  type DecryptableMessage,
} from "./crypto/envelope.ts";
import type { StoredIdentity } from "./crypto/index.ts";

export interface HistoryGapDevice {
  id: string;
  identityPublicKey: string;
}

export interface HistoryGap {
  message: MessageView;
  missingDevices: HistoryGapDevice[];
}

export interface HistoryGapPage {
  gaps: HistoryGap[];
  nextCursor: string | null;
}

/** 공유할 수 있는 메시지 목록(내 봉투는 있고 내 다른 기기 봉투는 없음). */
export async function fetchHistoryGaps(
  conversationId: string,
  options: { before?: string | undefined; limit?: number } = {},
): Promise<HistoryGapPage> {
  const limit = options.limit ?? 50;
  const query = `?limit=${limit}${options.before ? `&before=${options.before}` : ""}`;
  return api<HistoryGapPage>(
    `/api/conversations/${conversationId}/history-gaps${query}`,
  );
}

/** 다른 기기에 이력 공유를 요청한다(키는 서버로 보내지 않는다). */
export async function requestHistorySync(conversationId: string): Promise<void> {
  await api(`/api/conversations/${conversationId}/history-sync`, { method: "POST" });
}

/** 한 메시지의 콘텐츠 키를 내 다른 기기 봉투로 다시 포장해 올린다. */
export async function shareHistoryMessage(input: {
  identity: StoredIdentity;
  conversationId: string;
  gap: HistoryGap;
}): Promise<boolean> {
  const { identity, conversationId, gap } = input;
  if (gap.message.senderKeyId) return false;

  let contentKey: Uint8Array<ArrayBuffer>;
  try {
    contentKey = await exportMessageContentKey({
      identity,
      message: gap.message as unknown as DecryptableMessage,
    });
  } catch {
    // 이 기기에서도 풀 수 없는 메시지는 조용히 건너뛴다(다른 기기가 처리한다).
    return false;
  }

  const envelopes = await Promise.all(
    gap.missingDevices.map(async (device) => ({
      deviceId: device.id,
      ...(await wrapContentKeyForDevice({
        identity,
        targetIdentityPublicKey: device.identityPublicKey,
        contentKey,
      })),
    })),
  );
  if (envelopes.length === 0) return false;

  await api(`/api/conversations/${conversationId}/messages/${gap.message.id}/device-keys`, {
    method: "POST",
    body: { envelopes },
  });
  return true;
}

/**
 * 한 대화의 이력 공유를 끝까지 수행한다(최대 maxMessages).
 * WS `history.sync` 요청을 받은 기기가 호출한다. 공유한 메시지 수를 돌려준다.
 */
export async function shareConversationHistory(input: {
  identity: StoredIdentity;
  conversationId: string;
  maxMessages?: number;
}): Promise<number> {
  const maxMessages = input.maxMessages ?? 200;
  let shared = 0;
  let before: string | undefined;

  while (shared < maxMessages) {
    const page = await fetchHistoryGaps(input.conversationId, { before, limit: 50 });
    if (page.gaps.length === 0) break;

    for (const gap of page.gaps) {
      if (shared >= maxMessages) break;
      try {
        if (
          await shareHistoryMessage({
            identity: input.identity,
            conversationId: input.conversationId,
            gap,
          })
        ) {
          shared += 1;
        }
      } catch {
        // 봉투 추가가 실패해도(예: 대상 기기 폐기) 다음 메시지로 진행한다.
      }
    }

    if (!page.nextCursor) break;
    before = page.nextCursor;
  }

  return shared;
}
