import { createSign } from "node:crypto";

import type { FcmConfig } from "../config.js";

/**
 * Firebase Cloud Messaging HTTP v1 발송기(의존성 없이 구현).
 *
 * - 서비스 계정 키(env)로 RS256 JWT 를 만들어 OAuth2 액세스 토큰을 받아 캐시한다.
 * - 메시지는 **data 전용**(내용·발신자·파일 정보 없음)으로 보내고, 앱이 로컬 알림을 만든다.
 * - 서비스 계정 키·토큰은 로그에 남기지 않는다.
 */
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

interface CachedAccessToken {
  token: string;
  expiresAt: number;
}

const accessTokenCache = new Map<string, CachedAccessToken>();

function base64url(value: string | Buffer): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/** 서비스 계정 키로 OAuth2 JWT 어설션을 만든다(RS256). */
export function buildFcmAssertion(config: FcmConfig, nowMs: number): string {
  const issuedAt = Math.floor(nowMs / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: config.serviceAccount.clientEmail,
    scope: FCM_SCOPE,
    aud: config.tokenUrl,
    iat: issuedAt,
    exp: issuedAt + 3600,
  };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(config.serviceAccount.privateKey);
  return `${unsigned}.${base64url(signature)}`;
}

/** OAuth2 액세스 토큰. 만료 60초 전까지 캐시한다. */
export async function getFcmAccessToken(
  config: FcmConfig,
  nowMs = Date.now(),
): Promise<string> {
  const cacheKey = `${config.serviceAccount.clientEmail}:${config.tokenUrl}`;
  const cached = accessTokenCache.get(cacheKey);
  if (cached && cached.expiresAt - 60_000 > nowMs) return cached.token;

  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: buildFcmAssertion(config, nowMs),
    }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.arrayBuffer().catch(() => undefined);
    throw new Error(`FCM token request failed with ${response.status}`);
  }
  const payload = (await response.json()) as {
    access_token?: unknown;
    expires_in?: unknown;
  };
  if (typeof payload.access_token !== "string") {
    throw new Error("FCM token response is missing access_token");
  }
  const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : 3600;
  accessTokenCache.set(cacheKey, {
    token: payload.access_token,
    expiresAt: nowMs + expiresIn * 1000,
  });
  return payload.access_token;
}

/** 테스트에서 토큰 캐시를 비운다. */
export function resetFcmAccessTokenCache(): void {
  accessTokenCache.clear();
}

export interface FcmSendResult {
  status: number;
  /** 토큰이 해지/무효 — 저장된 토큰을 삭제해야 한다. */
  unregistered: boolean;
}

/**
 * data 메시지 1건을 고우선순위로 보낸다.
 * `data` 값은 모두 문자열이어야 하고, 통화/메시지 내용은 담지 않는다.
 */
export async function sendFcmMessage(
  config: FcmConfig,
  input: { token: string; data: Record<string, string>; ttlSeconds: number },
): Promise<FcmSendResult> {
  const accessToken = await getFcmAccessToken(config);
  const base = config.apiBaseUrl.replace(/\/+$/, "");
  const url = `${base}/v1/projects/${config.serviceAccount.projectId}/messages:send`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      message: {
        token: input.token,
        data: input.data,
        android: {
          priority: "HIGH",
          ttl: `${Math.max(0, Math.round(input.ttlSeconds))}s`,
        },
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text().catch(() => "");
  let unregistered = response.status === 404;
  if (!unregistered && response.status === 400 && text.includes("UNREGISTERED")) {
    unregistered = true;
  }
  return { status: response.status, unregistered };
}
