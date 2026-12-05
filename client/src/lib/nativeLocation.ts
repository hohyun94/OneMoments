import type {
  BackgroundGeolocationPlugin,
  CallbackError,
  Location as NativeLocation,
} from "@capacitor-community/background-geolocation";
import { Capacitor, registerPlugin } from "@capacitor/core";

import { watchLocation, type CurrentLocation, type LocationFailure } from "./geolocation.ts";

/**
 * 위치 추적 추상화.
 *
 * - 웹/PWA: `navigator.geolocation.watchPosition`(화면이 켜져 있는 동안만).
 * - 네이티브(안드로이드 래퍼): `@capacitor-community/background-geolocation` 의 포그라운드 서비스.
 *   `backgroundMessage` 를 주면 앱이 백그라운드/화면 꺼짐 상태에서도 갱신이 계속된다.
 *   (알림 권한 + `ACCESS_BACKGROUND_LOCATION` 필요, docs/41-native-wrapper.md)
 *
 * 이 플러그인은 JS 번들을 배포하지 않으므로(타입만 제공) 네이티브 브리지를 직접 등록한다.
 */
const BackgroundGeolocation = registerPlugin<BackgroundGeolocationPlugin>("BackgroundGeolocation");


export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

/** 백그라운드 추적을 지원하는 플랫폼인지(현재는 안드로이드 래퍼만). */
export function supportsBackgroundLocation(): boolean {
  return Capacitor.getPlatform() === "android";
}

export interface StartWatchOptions {
  onLocation: (location: CurrentLocation) => void;
  onError: (code: LocationFailure) => void;
  /** true 면 네이티브에서 백그라운드 갱신을 켠다(웹에서는 무시). */
  background?: boolean;
  /** 포그라운드 서비스 알림 문구. */
  backgroundTitle?: string;
  backgroundMessage?: string;
}

function mapNativeError(code: string | undefined): LocationFailure {
  switch (code) {
    case "NOT_AUTHORIZED":
      return "denied";
    case "LOCATION_UNKNOWN":
      return "unsupported";
    case "TIMEOUT":
      return "timeout";
    default:
      return "unavailable";
  }
}

/**
 * 위치 추적을 시작하고 **중단 함수**를 돌려준다.
 * 네이티브에서는 권한 프롬프트가 이 호출에서 뜬다(사용자 제스처 직후 호출할 것).
 */
export async function startLocationWatch(options: StartWatchOptions): Promise<() => void> {
  if (!isNativeApp()) {
    return watchLocation({ onLocation: options.onLocation, onError: options.onError });
  }

  const watcherOptions: Parameters<typeof BackgroundGeolocation.addWatcher>[0] = {
    requestPermissions: true,
    stale: false,
    distanceFilter: 10,
  };
  if (options.backgroundTitle) watcherOptions.backgroundTitle = options.backgroundTitle;
  if (options.background && options.backgroundMessage) {
    watcherOptions.backgroundMessage = options.backgroundMessage;
  }

  const id = await BackgroundGeolocation.addWatcher(
    watcherOptions,
    (position?: NativeLocation, error?: CallbackError) => {
      if (error) {
        options.onError(mapNativeError(error.code));
        return;
      }
      if (!position) return;
      options.onLocation({
        lat: position.latitude,
        lng: position.longitude,
        accuracy: position.accuracy,
      });
    },
  );

  return () => {
    void BackgroundGeolocation.removeWatcher({ id }).catch(() => undefined);
  };
}

/** 권한이 거부됐을 때 앱 설정 화면으로 보낸다(네이티브 전용). */
export async function openLocationSettings(): Promise<void> {
  if (!isNativeApp()) return;
  await BackgroundGeolocation.openSettings().catch(() => undefined);
}
