package com.onemoments.app.nativecore;

import org.json.JSONObject;

/** 네이티브 로그인 세션(쿠키 자체는 NativeCookieJar 에 저장). */
public final class NativeSession {
    public final String username;
    public final String userId;
    public final String deviceId;
    public final String csrfToken;
    public final String expiresAt;

    public NativeSession(
        String username,
        String userId,
        String deviceId,
        String csrfToken,
        String expiresAt
    ) {
        this.username = username;
        this.userId = userId;
        this.deviceId = deviceId;
        this.csrfToken = csrfToken;
        this.expiresAt = expiresAt;
    }

    public String toJson() {
        try {
            JSONObject root = new JSONObject();
            root.put("username", username);
            root.put("userId", userId);
            root.put("deviceId", deviceId);
            root.put("csrfToken", csrfToken);
            root.put("expiresAt", expiresAt);
            return root.toString();
        } catch (Exception error) {
            throw new IllegalStateException("Unable to serialize native session", error);
        }
    }

    public static NativeSession fromJson(String json) {
        try {
            JSONObject root = new JSONObject(json);
            return new NativeSession(
                root.getString("username"),
                root.getString("userId"),
                root.getString("deviceId"),
                root.getString("csrfToken"),
                root.optString("expiresAt", "")
            );
        } catch (Exception error) {
            throw new IllegalArgumentException("Invalid native session", error);
        }
    }
}
