import { api } from "./api.ts";

/**
 * 네이티브 앱(Android Capacitor) FCM 토큰 등록.
 *
 * - Capacitor `NativePush` 플러그인(네이티브 코드)이 FCM 토큰을 돌려준다.
 *   `google-services.json` 이 없는 빌드에서는 실패하므로 조용히 무시한다.
 * - 토큰은 서버의 `POST /api/push/native` 로 등록되며, 로그아웃·기기 폐기·계정 삭제 시 서버가 정리한다.
 * - 웹(브라우저)에서는 아무 일도 하지 않는다(Web Push 는 `push.ts`).
 */
interface NativePushBridge {
  getToken(): Promise<{ token?: string; platform?: string }>;
  requestNotificationsPermission?(): Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: Record<string, unknown>;
}

function nativePushBridge(): NativePushBridge | null {
  if (typeof window === "undefined") return null;
  const capacitor = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  const plugin = capacitor.Plugins?.NativePush as NativePushBridge | undefined;
  return plugin && typeof plugin.getToken === "function" ? plugin : null;
}

export function nativePushAvailable(): boolean {
  return nativePushBridge() !== null;
}

const REGISTER_INTERVAL_MS = 5 * 60_000;
let lastRegisteredAt = 0;

/** 네이티브 앱이면 FCM 토큰을 받아 서버에 등록한다(실패는 조용히 무시). */
export async function registerNativePush(force = false): Promise<boolean> {
  const bridge = nativePushBridge();
  if (!bridge) return false;
  const now = Date.now();
  if (!force && now - lastRegisteredAt < REGISTER_INTERVAL_MS) return false;
  lastRegisteredAt = now;
  try {
    await bridge.requestNotificationsPermission?.();
    const result = await bridge.getToken();
    const token = typeof result?.token === "string" ? result.token : "";
    const platform = result?.platform === "ios" ? "ios" : "android";
    if (token.length < 10) return false;
    await api("/api/push/native", { method: "POST", body: { token, platform } });
    return true;
  } catch {
    // FCM 미설정 빌드 등 — 웹 푸시/온라인 통화만 사용한다.
    return false;
  }
}
