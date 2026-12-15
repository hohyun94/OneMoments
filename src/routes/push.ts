import { Router } from "express";

import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import { AppError, asyncHandler } from "../http/errors.js";
import { getAuth, requireCsrf, requireSession } from "../http/middleware.js";
import {
  nativePushTokenBodySchema,
  pushSubscriptionBodySchema,
  pushUnsubscribeBodySchema,
} from "../http/validation.js";
import { isAllowedPushEndpoint, normalizePushKeys } from "../push/webPush.js";
import {
  removePushSubscription,
  upsertPushSubscription,
} from "../services/push.js";
import {
  removeNativePushTokensForDevice,
  upsertNativePushToken,
} from "../services/nativePush.js";

export function createPushRouter(db: Database, config: Config): Router {
  const router = Router();
  const session = requireSession(db);
  const csrf = requireCsrf(config);

  router.get(
    "/public-key",
    session,
    asyncHandler(async (_req, res) => {
      if (!config.vapidPublicKey) {
        throw new AppError(503, "PUSH_DISABLED", "Push notifications are not configured");
      }
      res.json({ publicKey: config.vapidPublicKey });
    }),
  );

  router.post(
    "/subscriptions",
    session,
    csrf,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const body = pushSubscriptionBodySchema.parse(req.body);
      const endpoint = new URL(body.endpoint);
      if (!isAllowedPushEndpoint(endpoint, config.nodeEnv !== "production")) {
        throw AppError.badRequest(
          "INVALID_PUSH_ENDPOINT",
          "Push endpoint must be a supported push service URL",
        );
      }
      if (!config.vapidPublicKey) {
        throw new AppError(503, "PUSH_DISABLED", "Push notifications are not configured");
      }

      let keys;
      try {
        keys = normalizePushKeys(body.keys.p256dh, body.keys.auth);
      } catch {
        throw AppError.badRequest(
          "INVALID_PUSH_KEYS",
          "Push subscription keys are invalid",
        );
      }

      const subscription = await upsertPushSubscription(db, {
        userId: auth.userId,
        deviceId: auth.deviceId,
        endpoint: body.endpoint,
        ...keys,
      });
      res.status(201).json({ subscription: { id: subscription.id } });
    }),
  );

  router.delete(
    "/subscriptions",
    session,
    csrf,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const body = pushUnsubscribeBodySchema.parse(req.body);
      await removePushSubscription(db, {
        userId: auth.userId,
        deviceId: auth.deviceId,
        endpoint: body.endpoint,
      });
      res.status(204).end();
    }),
  );

  /**
   * 네이티브 앱 FCM 토큰 등록/갱신.
   * 서버에 FCM 서비스 계정이 없어도 토큰은 저장해 둔다(설정 후 바로 발송 가능).
   */
  router.post(
    "/native",
    session,
    csrf,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const body = nativePushTokenBodySchema.parse(req.body ?? {});
      const row = await upsertNativePushToken(db, {
        userId: auth.userId,
        deviceId: auth.deviceId,
        platform: body.platform,
        token: body.token,
      });
      // 토큰 원문은 응답에도 담지 않는다.
      res.status(201).json({ token: { id: row.id } });
    }),
  );

  /** 로그아웃/기기 정리 시 이 기기의 네이티브 토큰을 모두 삭제한다. */
  router.delete(
    "/native",
    session,
    csrf,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      await removeNativePushTokensForDevice(db, auth.deviceId);
      res.status(204).end();
    }),
  );

  return router;
}
