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

export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  try {
    await api("/api/push/subscriptions", {
      method: "DELETE",
      body: { endpoint: subscription.endpoint },
    });
  } finally {
    await subscription.unsubscribe();
  }
}
