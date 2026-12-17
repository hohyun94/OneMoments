import { Router } from "express";
import { and, eq, inArray, isNull } from "drizzle-orm";

import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import { devices } from "../db/schema.js";
import { AppError, asyncHandler } from "../http/errors.js";
import { getAuth, requireSession } from "../http/middleware.js";
import { conversationIdParamsSchema } from "../http/validation.js";
import { defaultPresence, type PresenceRegistry } from "../realtime/presence.js";
import { requireParticipant } from "../services/conversations.js";
import { nativeTokenDeviceIdsForUser } from "../services/nativePush.js";
import { webPushDeviceIdsForUser } from "../services/push.js";
import { buildIceServers } from "../services/turn.js";

/**
 * 1:1 음성 통화 부트스트랩.
 *
 * 서버는 시그널링(WS)만 중계하고 미디어는 저장·복호화하지 않는다.
 * 여기서는 클라이언트가 `RTCPeerConnection` 을 만들 때 쓸 ICE 서버와 정책만 내려준다.
 * TURN 자격증명은 사용자·만료시각에 묶인 단기 값이라 로그/캐시에 남겨도 재사용 기간이 짧다.
 */
export function createCallsRouter(
  db: Database,
  config: Config,
  presence: PresenceRegistry = defaultPresence,
): Router {
  const router = Router();
  const session = requireSession(db);

  /**
   * 통화 대상 기기 — 상대의 **온라인 세션** + **네이티브 푸시(FCM) 토큰** + **Web Push 구독**이 있는 세션.
   *
   * 발신자는 이 중 하나를 골라 그 기기에만 벨을 울린다(`call.invite.toDeviceId`).
   * - 온라인: WS 로 즉시 벨
   * - 오프라인 네이티브: FCM data 푸시로 깨움
   * - 오프라인 브라우저(로그인 + 알림 켜짐): Web Push 알림으로 깨움
   * 셋 다 아니면 통화를 걸 수 없다.
   */
  router.get(
    "/targets",
    session,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const { conversationId } = conversationIdParamsSchema.parse({
        conversationId: req.query.conversationId,
      });
      const { conversation, peer } = await requireParticipant(db, {
        conversationId,
        userId: auth.userId,
      });
      if (conversation.kind !== "direct" || !peer) {
        throw new AppError(400, "CALL_REQUIRES_DIRECT", "Calls require a direct conversation");
      }
      res.setHeader("Cache-Control", "private, no-store");
      if (!config.calls.enabled || peer.deletedAt !== null) {
        res.json({ targets: [] });
        return;
      }
      const onlineIds = new Set(presence.onlineDeviceIds(peer.id));
      const nativeIds = new Set(await nativeTokenDeviceIdsForUser(db, peer.id));
      const webPushIds = new Set(await webPushDeviceIdsForUser(db, peer.id));
      const reachableIds = [...new Set([...onlineIds, ...nativeIds, ...webPushIds])];
      if (reachableIds.length === 0) {
        res.json({ targets: [] });
        return;
      }
      const rows = await db
        .select({
          id: devices.id,
          name: devices.name,
          platform: devices.platform,
        })
        .from(devices)
        .where(
          and(
            eq(devices.userId, peer.id),
            isNull(devices.revokedAt),
            inArray(devices.id, reachableIds),
          ),
        )
        .orderBy(devices.createdAt, devices.id);
      res.json({
        targets: rows.map((row) => ({
          ...row,
          online: onlineIds.has(row.id),
          nativePush: nativeIds.has(row.id),
          webPush: webPushIds.has(row.id),
        })),
      });
    }),
  );

  router.get(
    "/config",
    session,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        enabled: config.calls.enabled,
        videoEnabled: config.calls.enabled && config.calls.videoEnabled,
        iceServers: config.calls.enabled ? buildIceServers(config, auth.userId) : [],
        ringTimeoutSeconds: config.calls.ringTimeoutSeconds,
        /** 1:1 통화만 지원한다. 영상은 CALL_VIDEO_ENABLED 로 끌 수 있다. */
        media:
          config.calls.enabled && config.calls.videoEnabled ? ["audio", "video"] : ["audio"],
      });
    }),
  );

  return router;
}
