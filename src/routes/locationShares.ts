import { Router } from "express";

import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import { asyncHandler } from "../http/errors.js";
import { createRateLimiter, getAuth, requireCsrf, requireSession } from "../http/middleware.js";
import {
  createLocationPointBodySchema,
  createLocationShareBodySchema,
  locationPointsQuerySchema,
  locationShareParamsSchema,
} from "../http/validation.js";
import {
  createLocationShare,
  ensureAutoLocationPairs,
  getLocationShare,
  listLocationPoints,
  listLocationShares,
  postLocationPoint,
  revokeLocationShare,
} from "../services/locationShares.js";

/**
 * 실시간 위치 공유 API. 세션 기반이며 쓰기는 CSRF 를 요구한다.
 * 좌표는 암호문으로만 오가고 서버는 복호화하지 않는다.
 */
export function createLocationSharesRouter(db: Database, config: Config): Router {
  const router = Router();
  const csrf = requireCsrf(config);
  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 60,
    key: (req) => req.auth?.userId ?? req.ip ?? "unknown",
    message: "Too many location actions",
  });
  /** 위치 갱신은 30초 간격이지만 여유 있게 120/분까지 허용. */
  const pointLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 120,
    key: (req) => req.auth?.userId ?? req.ip ?? "unknown",
    message: "Too many location updates",
  });

  router.use(requireSession(db));

  /** 공유 시작. */
  router.post(
    "/",
    csrf,
    writeLimiter,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const body = createLocationShareBodySchema.parse(req.body);
      const created = await createLocationShare(db, config, {
        ownerUserId: auth.userId,
        viewerUserIds: body.viewerUserIds,
        ttlMinutes: body.ttlMinutes,
        label: body.label,
      });
      res.status(201).json(created);
    }),
  );

  /** 내가 볼 수 있는 활성 공유 목록. */
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      if (config.locationAutoPairs.length > 0) {
        await ensureAutoLocationPairs(db, config);
      }
      res.json({ shares: await listLocationShares(db, auth.userId) });
    }),
  );

  /** 세션 상세 — 참여자·기기(봉투 생성용). */
  router.get(
    "/:shareId",
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const { shareId } = locationShareParamsSchema.parse(req.params);
      res.json(await getLocationShare(db, shareId, auth.userId));
    }),
  );

  /** 위치 1건 전송(암호문). */
  router.post(
    "/:shareId/points",
    csrf,
    pointLimiter,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const { shareId } = locationShareParamsSchema.parse(req.params);
      const body = createLocationPointBodySchema.parse(req.body);
      const created = await postLocationPoint(db, config, {
        shareId,
        authorUserId: auth.userId,
        authorDeviceId: auth.deviceId,
        clientPointId: body.clientPointId,
        ciphertext: body.ciphertext,
        nonce: body.nonce,
        signature: body.signature,
        keys: body.keys,
      });
      res.status(201).json(created);
    }),
  );

  /** 위치 조회 — 내 기기 봉투가 있는 지점만. */
  router.get(
    "/:shareId/points",
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const { shareId } = locationShareParamsSchema.parse(req.params);
      const query = locationPointsQuerySchema.parse(req.query);
      const points = await listLocationPoints(db, {
        shareId,
        userId: auth.userId,
        since: query.since,
        limit: query.limit,
      });
      res.json({ points });
    }),
  );

  /** 공유 중지. */
  router.delete(
    "/:shareId",
    csrf,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const { shareId } = locationShareParamsSchema.parse(req.params);
      res.json(await revokeLocationShare(db, { shareId, ownerUserId: auth.userId }));
    }),
  );

  return router;
}
