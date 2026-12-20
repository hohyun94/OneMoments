package com.onemoments.app.nativecore;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 앱 실행 시 서버의 최신 상대 위치를 한 번 읽어 캐시한다.
 *
 * Foreground Service나 알림을 만들지 않고, 지도 화면이 열리기 전에 최근 값을
 * 준비해 두는 용도다. 복호화할 수 없는 포인트는 조용히 건너뛴다.
 */
public final class NativeLocationReader {
    private static final AtomicBoolean IN_FLIGHT = new AtomicBoolean();

    private NativeLocationReader() {}

    public static void readLatestAsync(Context context) {
        if (!IN_FLIGHT.compareAndSet(false, true)) return;
        Context app = context.getApplicationContext();
        ExecutorService executor = Executors.newSingleThreadExecutor();
        executor.execute(() -> {
            try {
                readLatest(app);
            } catch (Exception ignored) {
                // 세션/네트워크/봉투 오류는 다음 지도 갱신에서 재시도한다.
            } finally {
                IN_FLIGHT.set(false);
                executor.shutdown();
            }
        });
    }

    private static void readLatest(Context context) throws Exception {
        NativeAuthClient auth = new NativeAuthClient(context);
        NativeSession session = auth.currentSession();
        NativeIdentity identity = auth.currentIdentity();
        if (session == null || identity == null) return;

        NativeLocationApi api = new NativeLocationApi(context);
        long now = System.currentTimeMillis();
        String shareId = null;
        long latestAt = 0;
        JSONArray shares = api.shares();
        for (int index = 0; index < shares.length(); index += 1) {
            JSONObject share = shares.optJSONObject(index);
            if (share == null || share.optBoolean("isOwner")) continue;
            String lastPointAt = share.optString("lastPointAt", "");
            if (lastPointAt.isEmpty()) continue;
            long expiresAt = parseTime(share.optString("expiresAt", ""));
            if (expiresAt > 0 && expiresAt <= now) continue;
            long pointAt = parseTime(lastPointAt);
            if (pointAt >= latestAt) {
                latestAt = pointAt;
                shareId = share.optString("id", null);
            }
        }
        if (shareId == null) return;

        JSONArray points = api.points(shareId, 1);
        JSONObject point = points.optJSONObject(0);
        if (point == null) return;
        JSONObject payload = new JSONObject();
        payload.put("clientPointId", point.optString("clientPointId"));
        payload.put("ciphertext", point.optString("ciphertext"));
        payload.put("nonce", point.optString("nonce"));
        payload.put("signature", point.optString("signature"));
        payload.put("keys", point.optJSONArray("keys"));

        String plaintext = NativeLocationCipher.decrypt(
            identity,
            point.optString("authorSigningPublicKey"),
            shareId,
            payload.toString()
        );
        NativeLocationCache.put(NativeLocationCipher.decodeLocation(plaintext));
    }

    private static long parseTime(String value) {
        try {
            return Instant.parse(value).toEpochMilli();
        } catch (RuntimeException error) {
            return 0;
        }
    }
}
