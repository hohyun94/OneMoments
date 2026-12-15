package com.onemoments.app;

import android.Manifest;
import android.os.Build;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.messaging.FirebaseMessaging;

/**
 * FCM 토큰을 JS 로 노출하는 Capacitor 플러그인.
 *
 * - google-services.json 이 없는 빌드에서는 Firebase 초기화가 실패하므로 예외를 그대로 reject 한다.
 *   JS 는 실패를 조용히 무시하고 웹 푸시/온라인 통화만 사용한다.
 * - 알림 권한(Android 13+)은 requestNotificationsPermission 으로 사용자 제스처 안에서 요청한다.
 */
@CapacitorPlugin(name = "NativePush")
public class NativePushPlugin extends Plugin {
    private static final int POST_NOTIFICATIONS_REQUEST_CODE = 7101;

    @PluginMethod
    public void getToken(PluginCall call) {
        try {
            FirebaseMessaging.getInstance()
                .getToken()
                .addOnCompleteListener(task -> {
                    if (!task.isSuccessful() || task.getResult() == null) {
                        call.reject("FCM token unavailable");
                        return;
                    }
                    JSObject result = new JSObject();
                    result.put("token", task.getResult());
                    result.put("platform", "android");
                    call.resolve(result);
                });
        } catch (Exception error) {
            call.reject("Push notifications are not configured in this build", error);
        }
    }

    @PluginMethod
    public void requestNotificationsPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33) {
            ActivityCompat.requestPermissions(
                getActivity(),
                new String[] { Manifest.permission.POST_NOTIFICATIONS },
                POST_NOTIFICATIONS_REQUEST_CODE
            );
        }
        call.resolve();
    }
}
