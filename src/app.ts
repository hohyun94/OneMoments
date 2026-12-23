import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import cookieParser from "cookie-parser";
import { sql } from "drizzle-orm";
import express, { type Express, type RequestHandler } from "express";

import type { Config } from "./config.js";
import type { Database } from "./db/client.js";
import { AppError, asyncHandler, errorHandler, notFoundHandler } from "./http/errors.js";
import { renderMetrics } from "./metrics.js";
import { originGuard } from "./http/middleware.js";
import type { MessageBus } from "./realtime/bus.js";
import { createAuthRouter } from "./routes/auth.js";
import { createAndroidReleaseRouter } from "./routes/androidApp.js";
import { createGoogleOAuthRouter } from "./routes/googleOAuth.js";
import { createAdminRouter } from "./routes/admin.js";
import { createAttachmentsRouter } from "./routes/attachments.js";
import { createCallsRouter } from "./routes/calls.js";
import { createConversationsRouter } from "./routes/conversations.js";
import { createContactsRouter } from "./routes/contacts.js";
import { createDevicesRouter, createUsersRouter } from "./routes/devices.js";
import { createLinkPreviewRouter } from "./routes/linkPreview.js";
import { createPushRouter } from "./routes/push.js";
import { createInvitesRouter } from "./routes/invites.js";
import { createSignupRequestsRouter } from "./routes/signupRequests.js";
import { createDiariesRouter } from "./routes/diaries.js";
import { createLocationSharesRouter } from "./routes/locationShares.js";
import { createMomentsRouter } from "./routes/moments.js";

export interface AppOptions {
  db: Database;
  config: Config;
  bus: MessageBus;
}

function corsMiddleware(origins: string[]): RequestHandler {
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, X-CSRF-Token, X-Attachment-Client-Message-Id, X-Moment-Id",
      );
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
}

export function createApp(options: AppOptions): Express {
  const { db, config, bus } = options;
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy > 0) app.set("trust proxy", config.trustProxy);

  const bodyLimitKb = Math.ceil((config.maxCiphertextBytes * 2) / 1024) + 128;
  app.use(express.json({ limit: `${bodyLimitKb}kb` }));
  app.use(cookieParser());
  app.use(corsMiddleware(config.corsOrigins));
  app.use(originGuard(config));
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        // 지도 타일을 쓰도록 설정한 경우에만 그 오리진을 허용한다(지도 임베드는 하지 않는다).
        config.mapTileOrigin
          ? `img-src 'self' data: blob: ${config.mapTileOrigin}`
          : "img-src 'self' data: blob:",
        // 음성 메시지는 복호화한 Blob 을 objectURL 로 재생하므로 media-src 가 필요하다.
        "media-src 'self' blob:",
        // PDF 미리보기는 복호화한 Blob URL 을 iframe 으로 표시한다.
        "frame-src 'self' blob:",
        "font-src 'self' data:",
        // 주소 표시는 브라우저에서 Nominatim 역지오코딩을 호출한다(좌표는 서버로 보내지 않는다).
        "connect-src 'self' ws: wss: https://nominatim.openstreetmap.org",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
      ].join("; "),
    );
    // 위치·마이크·카메라는 같은 출처에서만 허용한다.
    res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(self), camera=(self)");
    next();
  });

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", service: "onemoments" });
  });

  app.get(
    "/readyz",
    asyncHandler(async (_req, res) => {
      await db.execute(sql`select 1`);
      res.json({ status: "ready" });
    }),
  );

  app.get(
    "/metrics",
    asyncHandler(async (req, res) => {
      if (config.metricsToken) {
        const header = req.headers.authorization;
        if (header !== `Bearer ${config.metricsToken}`) {
          throw AppError.unauthorized();
        }
      }
      let dbReady = true;
      try {
        await db.execute(sql`select 1`);
      } catch {
        dbReady = false;
      }
      res.type("text/plain; version=0.0.4").send(renderMetrics(dbReady));
    }),
  );

  app.use("/api/auth/google", createGoogleOAuthRouter(db, config));
  app.use("/api/android", createAndroidReleaseRouter(config));
  app.use("/api/auth", createAuthRouter(db, config));
  app.use("/api/admin", createAdminRouter(db, config));
  app.use("/api/signup-requests", createSignupRequestsRouter(db, config));
  app.use("/api/diaries", createDiariesRouter(db, config));
app.use("/api/location-shares", createLocationSharesRouter(db, config));
  app.use("/api/devices", createDevicesRouter(db, config));
  app.use("/api/users", createUsersRouter(db, config));
  app.use("/api/push", createPushRouter(db, config));
  app.use("/api/invites", createInvitesRouter({ db, config }));
  app.use("/api/attachments", createAttachmentsRouter(db, config));
  app.use("/api/call", createCallsRouter(db, config));
  app.use("/api/link-preview", createLinkPreviewRouter(db, config));
  app.use("/api/moments", createMomentsRouter(db, config));
  app.use("/api/contacts", createContactsRouter(db, config));
  app.use("/api/conversations", createConversationsRouter({ db, config, bus }));

  // 프로덕션: 클라이언트 빌드(dist)를 같은 서버에서 서빙한다.
  const clientDist =
    process.env.CLIENT_DIST_PATH ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../client/dist");
  if (existsSync(path.join(clientDist, "index.html"))) {
    app.use(express.static(clientDist, { index: false, maxAge: "1h" }));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/") || req.path === "/ws") {
        next();
        return;
      }
      // 관리자 화면은 검색엔진에 노출하지 않는다(로그인 화면에도 진입점을 두지 않는다).
      if (req.path === "/admin" || req.path.startsWith("/admin/")) {
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
      }
      res.sendFile(path.join(clientDist, "index.html"));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
