package com.onemoments.app.nativecore;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;

import com.onemoments.app.R;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 네이티브 앱 업데이트 확인.
 *
 * 앱 시작 시 공개 `/api/android/latest` 를 조회해 설치된 versionCode 보다 높으면
 * 24시간에 한 번 업데이트 안내를 표시한다. 실제 설치는 Android 브라우저/설치 화면이 담당한다.
 */
public final class NativeUpdateChecker {
    private static final long PROMPT_INTERVAL_MS = 24 * 60 * 60 * 1000L;
    private static final int TIMEOUT_MS = 5_000;

    private NativeUpdateChecker() {}

    public static void check(Activity activity) {
        String server = activity.getString(R.string.native_server_url).trim().replaceAll("/+$", "");
        if (server.isEmpty()) return;

        ExecutorService executor = Executors.newSingleThreadExecutor();
        executor.execute(() -> {
            try {
                long currentVersion = installedVersionCode(activity);
                JSONObject latest = fetchLatest(server);
                if (latest == null) return;
                long latestVersion = latest.optLong("versionCode", 0);
                if (latestVersion <= currentVersion) return;

                SharedPreferences prefs = activity.getSharedPreferences(
                    "onemoments-native",
                    Context.MODE_PRIVATE
                );
                long now = System.currentTimeMillis();
                int lastVersion = prefs.getInt("update_prompt_version", 0);
                long lastPromptAt = prefs.getLong("update_prompt_at", 0);
                if (lastVersion == latestVersion && now - lastPromptAt < PROMPT_INTERVAL_MS) {
                    return;
                }
                prefs.edit()
                    .putInt("update_prompt_version", (int) latestVersion)
                    .putLong("update_prompt_at", now)
                    .apply();

                String versionName = latest.optString("versionName", "");
                String relativeUrl = latest.optString("url", "/api/android/latest.apk");
                String target = relativeUrl.startsWith("http")
                    ? relativeUrl
                    : server + (relativeUrl.startsWith("/") ? "" : "/") + relativeUrl;
                activity.runOnUiThread(() -> {
                    if (activity.isFinishing() || activity.isDestroyed()) return;
                    new AlertDialog.Builder(activity)
                        .setTitle(R.string.native_update_title)
                        .setMessage(activity.getString(
                            R.string.native_update_message,
                            versionName
                        ))
                        .setPositiveButton(R.string.native_update_apply, (dialog, which) -> {
                            try {
                                activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(target)));
                            } catch (RuntimeException ignored) {
                                // 브라우저가 없으면 무시한다.
                            }
                        })
                        .setNegativeButton(R.string.native_update_later, null)
                        .show();
                });
            } catch (Exception ignored) {
                // 업데이트 확인 실패는 앱 동작을 막지 않는다.
            } finally {
                executor.shutdown();
            }
        });
    }

    private static long installedVersionCode(Context context) throws Exception {
        PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private static JSONObject fetchLatest(String server) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(
            server + "/api/android/latest"
        ).openConnection();
        try {
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestProperty("Accept", "application/json");
            if (connection.getResponseCode() != 200) return null;
            StringBuilder body = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8)
            )) {
                String line;
                while ((line = reader.readLine()) != null) {
                    body.append(line);
                }
            }
            return new JSONObject(body.toString()).optJSONObject("latest");
        } finally {
            connection.disconnect();
        }
    }
}
