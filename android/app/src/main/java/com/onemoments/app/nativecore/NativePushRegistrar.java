package com.onemoments.app.nativecore;

import android.content.Context;

import com.google.firebase.messaging.FirebaseMessaging;

/**
 * FCM 토큰을 서버에 등록한다.
 *
 * `google-services.json` 이 없는 빌드에서는 FirebaseMessaging 이 초기화되지 않으므로
 * 조용히 실패하고, 위치 Foreground Service 의 WebSocket 통화 대기만 사용한다.
 */
public final class NativePushRegistrar {
    private static volatile boolean requested;
    private static volatile String registeredUserId;

    private NativePushRegistrar() {}

    public static void register(Context context) {
        Context appContext = context.getApplicationContext();
        NativeSession session = new NativeAuthClient(appContext).currentSession();
        if (session == null) return;
        if (!session.userId.equals(registeredUserId)) {
            registeredUserId = session.userId;
            requested = false;
        }
        if (requested) return;
        requested = true;
        try {
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                if (!task.isSuccessful()) return;
                String token = task.getResult();
                if (token != null) registerToken(appContext, token);
            });
        } catch (Throwable ignored) {
            // Firebase 설정이 없는 빌드.
        }
    }

    /** FCM 토큰 갱신 콜백에서 호출한다. */
    public static void registerToken(Context context, String token) {
        if (token == null || token.length() < 10) return;
        Context appContext = context.getApplicationContext();
        new Thread(() -> {
            try {
                NativeAuthClient auth = new NativeAuthClient(appContext);
                if (auth.currentSession() == null) return;
                new NativeCallApi(appContext).registerNativePushToken(token);
            } catch (Exception ignored) {
                // 네트워크/세션 오류는 다음 갱신에서 재시도한다.
            }
        }, "native-push-register").start();
    }
}
