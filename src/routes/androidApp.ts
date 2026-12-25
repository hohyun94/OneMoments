import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";

import { Router } from "express";

import type { Config } from "../config.js";
import { AppError, asyncHandler } from "../http/errors.js";
import {
  androidReleaseApkPath,
  readAndroidBootstrapStatus,
  readAndroidRelease,
} from "../services/androidApp.js";

/**
 * 사이드로드 Android APK 배포(플레이스토어를 쓰지 않는 환경용).
 *
 * - **공개 라우트**다: 설치 링크를 브라우저 주소창에 붙여 열 수 있어야 한다. APK 에는 비밀이 없고
 *   메시지/키는 로그인 세션 뒤에만 있다.
 * - `GET /latest` — 앱 내 업데이트 확인용 메타데이터(버전·크기·SHA-256·다운로드 경로).
 * - `GET /latest.apk` — APK 스트리밍(Content-Disposition 첨부).
 * - `GET /status` — 공개 진단(부트스트랩 상태·실제 릴리스·활성화 여부).
 * - `POST /sync` — 운영자용 수동 동기화(metrics 토큰 필요).
 */
export function createAndroidReleaseRouter(config: Config): Router {
  const router = Router();

  function requireOpsToken(authorization: string | undefined): void {
    if (
      !config.metricsToken ||
      authorization !== `Bearer ${config.metricsToken}`
    ) {
      throw AppError.unauthorized();
    }
  }

  router.get(
    "/status",
    asyncHandler(async (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json({
        status: await readAndroidBootstrapStatus(config.androidApkDir),
        release: await readAndroidRelease(config.androidApkDir),
        bootstrapEnabled:
          (process.env.ANDROID_RELEASE_BOOTSTRAP ?? "true").toLowerCase() !== "false",
      });
    }),
  );

  router.post(
    "/sync",
    asyncHandler(async (req, res) => {
      requireOpsToken(req.headers.authorization);
      const moduleUrl = new URL(
        "../../scripts/bootstrap-android-release.mjs",
        import.meta.url,
      );
      const module = (await import(moduleUrl.href)) as {
        bootstrapAndroidRelease: () => Promise<boolean>;
      };
      const ok = await module.bootstrapAndroidRelease();
      res.setHeader("Cache-Control", "no-store");
      res.json({
        ok,
        status: await readAndroidBootstrapStatus(config.androidApkDir),
        release: await readAndroidRelease(config.androidApkDir),
      });
    }),
  );

  router.get(
    "/latest",
    asyncHandler(async (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const release = await readAndroidRelease(config.androidApkDir);
      if (!release) {
        res.json({ latest: null });
        return;
      }
      res.json({
        latest: {
          versionCode: release.versionCode,
          versionName: release.versionName,
          sizeBytes: release.sizeBytes,
          sha256: release.sha256,
          ...(release.publishedAt ? { publishedAt: release.publishedAt } : {}),
          ...(release.notes ? { notes: release.notes } : {}),
          url: "/api/android/latest.apk",
        },
      });
    }),
  );

  router.get(
    "/latest.apk",
    asyncHandler(async (_req, res) => {
      const release = await readAndroidRelease(config.androidApkDir);
      if (!release) {
        throw new AppError(
          404,
          "ANDROID_RELEASE_NOT_FOUND",
          "No Android build has been published",
        );
      }
      res.setHeader("Content-Type", "application/vnd.android.package-archive");
      res.setHeader("Content-Disposition", `attachment; filename="${release.file}"`);
      res.setHeader("Content-Length", String(release.sizeBytes));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Android-SHA256", release.sha256);
      res.setHeader("Cache-Control", "no-store");
      await pipeline(
        createReadStream(androidReleaseApkPath(config.androidApkDir, release)),
        res,
      );
    }),
  );

  return router;
}