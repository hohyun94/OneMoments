package com.onemoments.app;

/** 계산기에서 선택한 계정을 WebView 로그인 화면에 전달하는 프로세스 내 저장소. */
final class StealthLoginStore {
    private static String pendingUsername;

    private StealthLoginStore() {}

    static synchronized void setPendingUsername(String username) {
        pendingUsername = username;
    }

    static synchronized String consumePendingUsername() {
        String username = pendingUsername;
        pendingUsername = null;
        return username;
    }
}
