package com.onemoments.app.nativecore;

/** 앱 실행 시 서버에서 읽은 최신 상대 위치를 프로세스 메모리에만 보관한다. */
public final class NativeLocationCache {
    private static final long MAX_AGE_MS = 24 * 60 * 60 * 1000L;
    private static volatile Entry entry;

    private NativeLocationCache() {}

    public static void put(NativeLocationCipher.Location location) {
        if (location == null) return;
        entry = new Entry(location, System.currentTimeMillis());
    }

    public static NativeLocationCipher.Location get() {
        Entry value = entry;
        if (value == null) return null;
        if (System.currentTimeMillis() - value.readAt > MAX_AGE_MS) {
            entry = null;
            return null;
        }
        return value.location;
    }

    private static final class Entry {
        final NativeLocationCipher.Location location;
        final long readAt;

        Entry(NativeLocationCipher.Location location, long readAt) {
            this.location = location;
            this.readAt = readAt;
        }
    }
}
