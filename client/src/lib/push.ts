import { ApiError, api } from "./api.ts";

export type PushState = "unsupported" | "subscribed" | "unsubscribed";

export function pushSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** 사용자가 기기 관리에서 직접 "알림 끄기"를 누른 브라우저 표시(자동 켜짐이 되돌리지 않게 한다). */
const PUSH_OPTOUT_KEY = "onemoments.pushOptOut";
/** 이번 탭 세션에서 이미 권한을 물었는지(제스처마다 다시 묻지 않게 한다). */
const PUSH_PROMPTED_KEY = "onemoments.pushPrompted";

function safeStorageGet(storage: "local" | "session", key: string): string | null {
  try {
    const target = storage === "local" ? window.localStorage : window.sessionStorage;
    return target.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(
  storage: "local" | "session",
  key: string,
  value: string | null,
): void {
  try {
    const target = storage === "local" ? window.localStorage : window.sessionStorage;
    if (value === null) target.removeItem(key);
    else target.setItem(key, value);
  } catch {
    // 저장소를 쓸 수 없으면(사생활 모드 등) 기본값으로 동작한다.
  }
}

export function pushOptedOut(): boolean {
  return safeStorageGet("local", PUSH_OPTOUT_KEY) === "1";
}

export function setPushOptOut(value: boolean): void {
  safeStorageSet("local", PUSH_OPTOUT_KEY, value ? "1" : null);
}

function promptedThisSession(): boolean {
  return safeStorageGet("session", PUSH_PROMPTED_KEY) === "1";
}

function markPromptedThisSession(): void {
  safeStorageSet("session", PUSH_PROMPTED_KEY, "1");
}

export type AutoPushAction = "subscribe" | "prompt" | "skip";

/**
 * "알림 켜기" 기본값 동작 결정.
 *
 * - 미지원/명시적 끄기(optOut)/브라우저 차단(denied) 이면 아무 것도 하지 않는다.
 * - 이미 권한이 있으면(granted) 조용히 구독을 복구한다.
 * - 아직 묻지 않았으면(default) **첫 사용자 제스처에서 한 번** 권한을 요청한다
 *   (브라우저가 제스처 밖 권한 요청을 막기 때문). 같은 탭 세션에서 두 번 묻지 않는다.
 */
export function autoPushAction(input: {
  supported: boolean;
  permission: string | null;
  optedOut: boolean;
  prompted: boolean;
}): AutoPushAction {
  if (!input.supported || input.optedOut) return "skip";
  if (input.permission === "granted") return "subscribe";
  if (input.permission === "default") return input.prompted ? "skip" : "prompt";
  return "skip";
}

/** Capacitor 네이티브 앱은 웹 푸시 대신 FCM 을 쓴다(웹 권한 요청을 띄우지 않는다). */
function isNativeShell(): boolean {
  if (typeof window === "undefined") return false;
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor;
  return Boolean(capacitor?.isNativePlatform?.());
}

function base64UrlToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  return navigator.serviceWorker.ready;
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return null;
  return registration.pushManager.getSubscription();
}

/** 통화 알림(수신/부재중)을 닫는다(수락·거절·종료 시). 실패해도 통화 흐름을 막지 않는다. */
export async function closeCallNotification(conversationId: string): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const notifications = await registration?.getNotifications({
      tag: `onemoments-call-${conversationId}`,
    });
    for (const notification of notifications ?? []) notification.close();
  } catch {
    // 알림 정리는 best-effort 다.
  }
}

/**
 * 탭이 보이지 않을 때(백그라운드) WS 로 온 수신 초대를 **시스템 알림**으로도 띄운다.
 * 알림 권한이 없으면 아무 일도 하지 않는다(인앱 벨소리·진동은 계속 동작).
 */
export async function showIncomingCallNotification(input: {
  conversationId: string;
  callId: string;
  media: "audio" | "video";
}): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return;
    const label = input.media === "video" ? "영상" : "음성";
    await registration.showNotification("OneMoments", {
      body: `${label} 통화가 걸려왔습니다.`,
      icon: "/icon.svg",
      badge: "/icon.svg",
      tag: `onemoments-call-${input.conversationId}`,
      requireInteraction: true,
      silent: false,
      vibrate: [600, 400, 600, 400, 600],
      renotify: true,
      data: {
        conversationId: input.conversationId,
        callId: input.callId,
        url: `/c/${input.conversationId}?call=${input.callId}`,
      },
    } as NotificationOptions);
  } catch {
    // 알림 표시는 best-effort 다.
  }
}

/** 권한이 이미 granted 인 상태에서 구독을 만들고 서버에 등록한다(자동/수동 공용). */
async function registerSubscription(): Promise<void> {
  const registration = await pushRegistration();
  let publicKey: string;
  try {
    ({ publicKey } = await api<{ publicKey: string }>("/api/push/public-key"));
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) {
      throw new Error("서버에서 푸시 알림이 설정되지 않았습니다.");
    }
    throw error;
  }

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToUint8Array(publicKey),
    });
  }

  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new Error("푸시 구독 정보를 만들 수 없습니다.");
  }
  await api("/api/push/subscriptions", {
    method: "POST",
    body: {
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    },
  }).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 503) {
      throw new Error("서버에서 푸시 알림이 설정되지 않았습니다.");
    }
    throw error;
  });
}

export async function enablePush(): Promise<void> {
  if (!pushSupported()) {
    throw new Error("이 브라우저는 푸시 알림을 지원하지 않습니다.");
  }
  if (Notification.permission === "denied") {
    throw new Error("브라우저 설정에서 알림이 차단되어 있습니다. 사이트 권한을 변경해 주세요.");
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("알림 권한이 필요합니다.");
  }
  await registerSubscription();
  // 사용자가 직접 켰으므로 "끄기" 표시를 해제한다.
  setPushOptOut(false);
}

/**
 * 알림이 기본 켜짐이므로, 권한이 이미 있으면 조용히 구독을 복구한다(로그인·복귀 시).
 * 권한이 아직 없으면(제스처 필요) 아무 것도 하지 않는다 — `initAutoPush` 가 처리한다.
 */
export async function ensurePushEnabled(): Promise<boolean> {
  if (isNativeShell() || !pushSupported()) return false;
  if (autoPushAction({
    supported: true,
    permission: Notification.permission,
    optedOut: pushOptedOut(),
    prompted: false,
  }) !== "subscribe") {
    return false;
  }
  try {
    await registerSubscription();
    return true;
  } catch {
    // 서버 푸시 미설정(503)·네트워크 오류 등은 조용히 무시한다.
    return false;
  }
}

// Safari 등 일부 브라우저는 click 을 명확한 사용자 제스처로 본다(첫 프롬프트 후 리스너는 제거된다).
const AUTO_PROMPT_EVENTS = ["pointerdown", "click", "keydown", "touchstart"] as const;

/**
 * "알림 켜기" 기본값 초기화(로그인 상태에서 호출).
 *
 * - 권한이 이미 있으면 즉시 구독을 복구하고, 포그라운드 복귀 시에도 다시 확인한다.
 * - 권한이 아직 없으면 **첫 사용자 제스처에서 한 번** 권한을 요청해 구독한다
 *   (브라우저가 제스처 밖 권한 요청을 막는다). 같은 탭 세션에서 반복 요청하지 않는다.
 * - 사용자가 "알림 끄기"를 누른 브라우저, 차단된 브라우저, 네이티브 셸(FCM 사용)에서는 동작하지 않는다.
 */
export function initAutoPush(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  if (isNativeShell() || !pushSupported()) return () => {};

  let disposed = false;

  const action = () =>
    autoPushAction({
      supported: true,
      permission: Notification.permission,
      optedOut: pushOptedOut(),
      prompted: promptedThisSession(),
    });

  const cleanup = () => {
    for (const event of AUTO_PROMPT_EVENTS) {
      window.removeEventListener(event, onGesture, true);
    }
  };

  const onGesture = () => {
    if (disposed || action() !== "prompt") {
      cleanup();
      return;
    }
    markPromptedThisSession();
    // 제스처 처리 중 동기적으로 호출해야 브라우저가 허용한다.
    void Notification.requestPermission()
      .then((permission) => {
        if (permission === "granted") return registerSubscription();
        return undefined;
      })
      .catch(() => undefined)
      .finally(() => cleanup());
  };

  const maybeSubscribe = () => {
    if (disposed || action() !== "subscribe") return;
    void registerSubscription().catch(() => undefined);
  };

  const initial = action();
  if (initial === "subscribe") maybeSubscribe();
  if (initial === "prompt") {
    for (const event of AUTO_PROMPT_EVENTS) {
      window.addEventListener(event, onGesture, { capture: true, passive: true });
    }
  }

  const onVisibility = () => {
    if (document.visibilityState === "visible") maybeSubscribe();
  };
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    disposed = true;
    cleanup();
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

export async function disablePush(options: { optOut?: boolean } = {}): Promise<void> {
  if (!pushSupported()) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) {
    // 구독이 없어도 사용자가 직접 끈 것이면 자동 켜짐을 막는다.
    if (options.optOut) setPushOptOut(true);
    return;
  }
  try {
    await api("/api/push/subscriptions", {
      method: "DELETE",
      body: { endpoint: subscription.endpoint },
    });
  } finally {
    await subscription.unsubscribe();
    if (options.optOut) setPushOptOut(true);
  }
}
