package com.onemoments.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.ActivityCompat;
import androidx.core.content.pm.PackageInfoCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.messaging.FirebaseMessaging;

/**
 * FCM 토큰과 앱 버전/외부 링크 열기를 JS 로 노출하는 Capacitor 플러그인.
 *
 * - google-services.json 이 없는 빌드에서는 Firebase 초기화가 실패하므로 예외를 그대로 reject 한다.
 *   JS 는 실패를 조용히 무시하고 웹 푸시/온라인 통화만 사용한다.
 * - 알림 권한(Android 13+)은 requestNotificationsPermission 으로 사용자 제스처 안에서 요청한다.
 * - 앱 버전은 사이드로드 APK 업데이트 확인(`GET /api/android/latest`)에 쓰고,
 *   openExternalUrl 은 APK 다운로드 링크를 시스템 브라우저로 연다.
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

    /** 설치된 앱의 versionCode/versionName(BuildConfig 없이 PackageManager 로 읽는다). */
    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            PackageInfo info = getContext()
                .getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("versionCode", PackageInfoCompat.getLongVersionCode(info));
            result.put("versionName", info.versionName == null ? "" : info.versionName);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("App version unavailable", error);
        }
    }

    /** 가짜 로그인 칸에 값이 있으면 실제 앱을 닫고 계산기 화면으로 돌아간다. */
    @PluginMethod
    public void returnToCalculator(PluginCall call) {
        try {
            Intent intent = new Intent(getContext(), CalculatorActivity.class);
            intent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK |
                Intent.FLAG_ACTIVITY_CLEAR_TOP |
                Intent.FLAG_ACTIVITY_SINGLE_TOP
            );
            getContext().startActivity(intent);
            call.resolve();
            if (getActivity() != null) getActivity().finish();
        } catch (Exception error) {
            call.reject("Unable to open calculator", error);
        }
    }

    /** 계산기에서 선택한 계정(예: one)을 로그인 화면에 한 번만 전달한다. */
    @PluginMethod
    public void consumePendingAccount(PluginCall call) {
        JSObject result = new JSObject();
        String username = StealthLoginStore.consumePendingUsername();
        if (username != null) result.put("username", username);
        call.resolve(result);
    }

    /** 외부 브라우저로 http(s) URL 을 연다(APK 다운로드 링크용). */
    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            call.reject("Only http(s) URLs are allowed");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to open URL", error);
        }
    }
}
