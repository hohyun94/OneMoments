import { api } from "./api.ts";

/**
 * 사이드로드 Android APK 업데이트 확인(플레이스토어를 쓰지 않는 배포).
 *
 * - 서버 `GET /api/android/latest` 가 배포 중인 APK 메타데이터를 알려준다.
 * - 네이티브 앱이면 `NativePush.getAppVersion` 으로 설치된 versionCode 를 읽어 비교하고,
 *   더 새로우면 다운로드 링크를 시스템 브라우저로 연다.
 * - 웹(브라우저)에서는 아무 것도 하지 않는다.
 */
interface NativeAppBridge {
  getAppVersion?(): Promise<{ versionCode?: number; versionName?: string }>;
  openExternalUrl?(options: { url: string }): Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: Record<string, unknown>;
}

/** Capacitor 네이티브 셸(설치된 Android 앱)인지. 웹 전용 UI(APK 다운로드 등)를 숨길 때 쓴다. */
export function isNativeAppShell(): boolean {
  if (typeof window === "undefined") return false;
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor;
  return Boolean(capacitor?.isNativePlatform?.());
}

function nativeAppBridge(): NativeAppBridge | null {
  if (typeof window === "undefined") return null;
  const capacitor = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  if (typeof capacitor.getPlatform === "function" && capacitor.getPlatform() !== "android") {
    return null;
  }
  const plugin = capacitor.Plugins?.NativePush as NativeAppBridge | undefined;
  return plugin && typeof plugin.getAppVersion === "function" ? plugin : null;
}

export interface AndroidLatestRelease {
  versionCode: number;
  versionName: string;
  sizeBytes: number;
  sha256: string;
  publishedAt?: string;
  notes?: string;
  url: string;
}

export interface AndroidUpdateInfo {
  currentVersionCode: number;
  currentVersionName: string;
  latest: AndroidLatestRelease & { absoluteUrl: string };
}

/** 서버가 내려준 상대 URL 을 현재 사이트 기준 절대 URL 로 바꾼다. */
export function resolveAndroidDownloadUrl(url: string, origin: string): string {
  return new URL(url, origin).toString();
}

/** versionCode 는 단조 증가하므로 숫자 비교만으로 최신 여부를 판단한다. */
export function isNewerVersionCode(current: number, latest: number): boolean {
  return Number.isFinite(latest) && Number.isFinite(current) && latest > current;
}

/** 설치된 앱보다 새 APK 가 서버에 있으면 정보를 반환한다(없거나 웹이면 null). */
export async function checkAndroidUpdate(): Promise<AndroidUpdateInfo | null> {
  const bridge = nativeAppBridge();
  if (!bridge?.getAppVersion) return null;

  let current: { versionCode?: number; versionName?: string } | undefined;
  try {
    current = await bridge.getAppVersion();
  } catch {
    return null;
  }
  const currentVersionCode = typeof current?.versionCode === "number" ? current.versionCode : 0;
  const currentVersionName = typeof current?.versionName === "string" ? current.versionName : "";

  let response: { latest: AndroidLatestRelease | null };
  try {
    response = await api<{ latest: AndroidLatestRelease | null }>("/api/android/latest");
  } catch {
    return null;
  }
  const latest = response?.latest;
  if (!latest || !isNewerVersionCode(currentVersionCode, latest.versionCode)) return null;

  return {
    currentVersionCode,
    currentVersionName,
    latest: {
      ...latest,
      absoluteUrl: new URL(latest.url, window.location.origin).toString(),
    },
  };
}

/** APK 다운로드 링크를 연다(네이티브: 시스템 브라우저, 웹: 새 창). */
export async function openAndroidDownload(url: string): Promise<void> {
  const bridge = nativeAppBridge();
  if (bridge?.openExternalUrl) {
    try {
      await bridge.openExternalUrl({ url });
      return;
    } catch {
      // 플러그인 호출 실패 시 브라우저 폴백으로 이어간다.
    }
  }
  if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
}