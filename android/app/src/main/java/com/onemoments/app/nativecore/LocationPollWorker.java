package com.onemoments.app.nativecore;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** 시간당 WorkManager 위치 폴링. 상시 알림을 만들지 않는다. */
public final class LocationPollWorker extends Worker {
    private static final long LOCATION_TIMEOUT_SECONDS = 20L;
    private static final long RECENT_FIX_MS = 2 * 60 * 60 * 1000L;

    public LocationPollWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        if (!hasBackgroundLocation(context)) return Result.success();

        NativeAuthClient auth = new NativeAuthClient(context);
        NativeSession session = auth.currentSession();
        NativeIdentity identity = auth.currentIdentity();
        if (session == null || identity == null) return Result.success();

        Location location = currentLocation(context);
        if (location == null) return Result.success();

        try {
            upload(context, session, identity, location);
            return Result.success();
        } catch (Exception error) {
            return Result.retry();
        }
    }

    private boolean hasBackgroundLocation(Context context) {
        boolean foreground =
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED;
        if (!foreground) return false;
        if (Build.VERSION.SDK_INT >= 29) {
            return ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_BACKGROUND_LOCATION
            ) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }
    private Location currentLocation(Context context) {
        LocationManager manager =
            (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (manager == null) return null;

        Location last = newestLastKnown(manager);
        if (last != null && System.currentTimeMillis() - last.getTime() < RECENT_FIX_MS) {
            return last;
        }

        final CountDownLatch latch = new CountDownLatch(1);
        final Location[] best = {last};
        LocationListener listener = new LocationListener() {
            @Override
            public void onLocationChanged(Location location) {
                if (best[0] == null || location.getTime() > best[0].getTime()) {
                    best[0] = location;
                }
                latch.countDown();
            }

            @Override
            public void onStatusChanged(String provider, int status, Bundle extras) {}

            @Override
            public void onProviderEnabled(String provider) {}

            @Override
            public void onProviderDisabled(String provider) {}
        };

        try {
            for (String provider : new String[] {
                LocationManager.GPS_PROVIDER,
                LocationManager.NETWORK_PROVIDER
            }) {
                try {
                    if (manager.isProviderEnabled(provider)) {
                        manager.requestLocationUpdates(
                            provider,
                            0L,
                            0f,
                            listener,
                            Looper.getMainLooper()
                        );
                    }
                } catch (RuntimeException ignored) {
                    // 사용할 수 없는 provider는 건너뛴다.
                }
            }
            latch.await(LOCATION_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } finally {
            try {
                manager.removeUpdates(listener);
            } catch (RuntimeException ignored) {
                // 이미 해제됨.
            }
        }

        if (best[0] == null) return null;
        if (System.currentTimeMillis() - best[0].getTime() > RECENT_FIX_MS) return null;
        return best[0];
    }

    private Location newestLastKnown(LocationManager manager) {
        Location best = null;
        for (String provider : new String[] {
            LocationManager.GPS_PROVIDER,
            LocationManager.NETWORK_PROVIDER
        }) {
            try {
                Location candidate = manager.getLastKnownLocation(provider);
                if (candidate != null && (best == null || candidate.getTime() > best.getTime())) {
                    best = candidate;
                }
            } catch (RuntimeException ignored) {
                // 권한/프로바이더 오류는 무시한다.
            }
        }
        return best;
    }

    private void upload(
        Context context,
        NativeSession session,
        NativeIdentity identity,
        Location location
    ) throws Exception {
        NativeLocationApi api = new NativeLocationApi(context);
        String shareId = ensureShare(api, session);
        if (shareId == null) return;
        JSONObject detail = api.shareDetail(shareId);
        List<NativeLocationCipher.Recipient> recipients = recipients(detail);
        if (recipients.isEmpty()) return;

        String clientPointId = UUID.randomUUID().toString();
        String envelope = NativeLocationCipher.encrypt(
            identity,
            shareId,
            clientPointId,
            new NativeLocationCipher.Location(
                location.getLatitude(),
                location.getLongitude(),
                location.getAccuracy(),
                Instant.ofEpochMilli(location.getTime()).toString(),
                null
            ),
            recipients
        );
        api.postPoint(shareId, envelope);
    }

    private String ensureShare(NativeLocationApi api, NativeSession session) throws Exception {
        String peer;
        if ("one".equalsIgnoreCase(session.username)) {
            peer = "ssuhan";
        } else if ("ssuhan".equalsIgnoreCase(session.username)) {
            peer = "one";
        } else {
            return null;
        }
        String peerUserId = api.findUserIdByUsername(peer);
        if (peerUserId == null) return null;

        long now = System.currentTimeMillis();
        JSONArray shares = api.shares();
        for (int index = 0; index < shares.length(); index += 1) {
            JSONObject share = shares.optJSONObject(index);
            if (share == null || !share.optBoolean("isOwner")) continue;
            String id = share.optString("id", null);
            long expires = parseTime(share.optString("expiresAt", ""));
            if (id == null || expires - now <= 60 * 60 * 1000L) continue;
            JSONObject detail = api.shareDetail(id);
            JSONArray viewers = detail.optJSONArray("viewers");
            if (viewers == null) continue;
            for (int viewerIndex = 0; viewerIndex < viewers.length(); viewerIndex += 1) {
                JSONObject viewer = viewers.optJSONObject(viewerIndex);
                if (viewer != null
                    && peer.equalsIgnoreCase(viewer.optString("username"))) {
                    return id;
                }
            }
        }

        JSONObject created = api.createShare(peerUserId, 24 * 60);
        return created.optString("shareId", null);
    }

    private List<NativeLocationCipher.Recipient> recipients(JSONObject detail) {
        List<NativeLocationCipher.Recipient> result = new ArrayList<>();
        JSONArray viewers = detail.optJSONArray("viewers");
        if (viewers == null) return result;
        for (int index = 0; index < viewers.length(); index += 1) {
            JSONObject viewer = viewers.optJSONObject(index);
            if (viewer == null) continue;
            JSONArray devices = viewer.optJSONArray("devices");
            if (devices == null) continue;
            for (int deviceIndex = 0; deviceIndex < devices.length(); deviceIndex += 1) {
                JSONObject device = devices.optJSONObject(deviceIndex);
                if (device == null) continue;
                String deviceId = device.optString("id", null);
                String publicKey = device.optString("identityPublicKey", null);
                if (deviceId != null && publicKey != null) {
                    result.add(new NativeLocationCipher.Recipient(deviceId, publicKey));
                }
            }
        }
        return result;
    }

    private long parseTime(String value) {
        try {
            return Instant.parse(value).toEpochMilli();
        } catch (RuntimeException error) {
            return 0;
        }
    }
}

