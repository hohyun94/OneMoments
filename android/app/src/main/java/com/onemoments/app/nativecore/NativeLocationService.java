package com.onemoments.app.nativecore;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;

import com.onemoments.app.R;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import com.onemoments.app.CalculatorActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 네이티브 위치 공유 Foreground Service.
 *
 * 로그인 세션과 one/ssuhan 연락처를 사용해 24시간 공유를 자동 생성/재사용하고,
 * 위치를 v1 E2E 봉투로 암호화해 전송한다. Android 정책상 상시 알림이 표시된다.
 */
public final class NativeLocationService extends Service implements LocationListener {
    private static final String CHANNEL_ID = "onemoments_native_sync";
    private static final int NOTIFICATION_ID = 7101;
    private static final long PUSH_INTERVAL_MS = 30_000L;
    private static final long RENEW_BEFORE_MS = 60 * 60 * 1000L;
    private static final int SHARE_TTL_MINUTES = 24 * 60;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private LocationManager locationManager;
    private NativeAuthClient authClient;
    private NativeLocationApi api;
    private NativeIdentity identity;
    private NativeSession session;
    private volatile String shareId;
    private volatile long shareExpiresAt;
    private volatile long lastPushAt;
    private volatile Location lastLocation;
    private volatile boolean running;
    private volatile String ringingCallId;
    private NativeCallSignaling callSignaling;
    private String callSignalingUserId;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // startForegroundService()는 5초 안에 startForeground()를 요구한다.
        // Keystore/세션 복호화보다 먼저 foreground를 올린다.
        if (!hasLocationPermission()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!startLocationForeground()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        authClient = new NativeAuthClient(this);
        api = new NativeLocationApi(this);
        session = authClient.currentSession();
        identity = authClient.currentIdentity();
        shareId = null;
        shareExpiresAt = 0;
        if (session == null || identity == null) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        NativePushRegistrar.register(this);
        startCallSignaling();
        if (!running) {
            running = true;
            startLocationUpdates();
        }
        return START_STICKY;
    }

    private boolean hasLocationPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean startLocationForeground() {
        try {
            Notification value = notification();
            if (Build.VERSION.SDK_INT >= 29) {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    value,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                );
            } else {
                startForeground(NOTIFICATION_ID, value);
            }
            return true;
        } catch (RuntimeException error) {
            // 권한/백그라운드 시작 제한 시 앱을 죽이지 않고 서비스만 내린다.
            return false;
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        NativeCallSignaling signaling = callSignaling;
        callSignaling = null;
        callSignalingUserId = null;
        if (signaling != null) signaling.close();
        if (locationManager != null) {
            try {
                locationManager.removeUpdates(this);
            } catch (Exception ignored) {
                // 권한/프로바이더가 이미 사라졌을 수 있다.
            }
        }
        executor.shutdownNow();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startLocationUpdates() {
        if (locationManager == null) return;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            != PackageManager.PERMISSION_GRANTED
            && ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
            != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        for (String provider : new String[] {
            LocationManager.GPS_PROVIDER,
            LocationManager.NETWORK_PROVIDER
        }) {
            try {
                if (!locationManager.isProviderEnabled(provider)) continue;
                locationManager.requestLocationUpdates(
                    provider,
                    PUSH_INTERVAL_MS,
                    10,
                    this,
                    Looper.getMainLooper()
                );
            } catch (Exception ignored) {
                // 사용할 수 없는 프로바이더는 건너뛴다.
            }
        }
    }

    @Override
    public void onLocationChanged(Location location) {
        lastLocation = location;
        pushLocation(location);
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onProviderEnabled(String provider) {}

    @Override
    public void onProviderDisabled(String provider) {}

    private void pushLocation(Location location) {
        if (location == null || session == null || identity == null) return;
        long now = System.currentTimeMillis();
        if (now - lastPushAt < PUSH_INTERVAL_MS) return;
        lastPushAt = now;

        executor.execute(() -> {
            try {
                String activeShareId = ensureShare();
                if (activeShareId == null) return;
                JSONObject detail = api.shareDetail(activeShareId);
                List<NativeLocationCipher.Recipient> recipients = recipients(detail);
                if (recipients.isEmpty()) return;

                String clientPointId = UUID.randomUUID().toString();
                String envelope = NativeLocationCipher.encrypt(
                    identity,
                    activeShareId,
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
                api.postPoint(activeShareId, envelope);
            } catch (Exception error) {
                // 만료/세션/권한 오류는 다음 갱신에서 새 공유로 재시도한다.
                shareId = null;
                shareExpiresAt = 0;
            }
        });
    }

    private String ensureShare() throws Exception {
        long now = System.currentTimeMillis();
        if (shareId != null && shareExpiresAt - now > RENEW_BEFORE_MS) {
            return shareId;
        }
        String peerUsername;
        if ("one".equalsIgnoreCase(session.username)) {
            peerUsername = "ssuhan";
        } else if ("ssuhan".equalsIgnoreCase(session.username)) {
            peerUsername = "one";
        } else {
            return null;
        }
        String peerUserId = api.findUserIdByUsername(peerUsername);
        if (peerUserId == null) return null;

        JSONArray shares = api.shares();
        for (int index = 0; index < shares.length(); index += 1) {
            JSONObject share = shares.optJSONObject(index);
            if (share == null || !share.optBoolean("isOwner")) continue;
            String id = share.optString("id", null);
            long expires = parseTime(share.optString("expiresAt", ""));
            if (id == null || expires - now <= RENEW_BEFORE_MS) continue;
            JSONObject detail = api.shareDetail(id);
            JSONArray viewers = detail.optJSONArray("viewers");
            boolean hasPeer = false;
            if (viewers != null) {
                for (int viewerIndex = 0; viewerIndex < viewers.length(); viewerIndex += 1) {
                    JSONObject viewer = viewers.optJSONObject(viewerIndex);
                    if (viewer != null
                        && peerUsername.equalsIgnoreCase(viewer.optString("username"))) {
                        hasPeer = true;
                        break;
                    }
                }
            }
            if (hasPeer) {
                shareId = id;
                shareExpiresAt = expires;
                return id;
            }
        }

        JSONObject created = api.createShare(peerUserId, SHARE_TTL_MINUTES);
        String id = created.getString("shareId");
        shareId = id;
        shareExpiresAt = parseTime(created.optString("expiresAt", ""));
        return id;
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
        } catch (Exception error) {
            return 0;
        }
    }

    private Notification notification() {
        Intent open = new Intent(this, CalculatorActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            0,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(getString(R.string.native_sync_title))
            .setContentText(getString(R.string.native_sync_active))
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setSilent(true)
            .build();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "동기화",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setSound(null, null);
        manager.createNotificationChannel(channel);
    }

    /** 위치 서비스가 살아 있는 동안 통화 초대를 받는 WebSocket 을 유지한다. */
    private void startCallSignaling() {
        if (session == null) return;
        if (callSignaling != null && session.userId.equals(callSignalingUserId)) return;
        if (callSignaling != null) {
            callSignaling.close();
            callSignaling = null;
        }
        callSignalingUserId = session.userId;
        callSignaling = new NativeCallSignaling(this, new NativeCallSignaling.Listener() {
            @Override
            public void onOpen() {}

            @Override
            public void onFrame(org.json.JSONObject frame) {
                handleCallFrame(frame);
            }

            @Override
            public void onClosed() {}
        });
        callSignaling.connect();
    }

    private void handleCallFrame(org.json.JSONObject frame) {
        String type = frame.optString("type");
        String incomingCall = frame.optString("callId", null);
        String conversation = frame.optString("conversationId", null);
        if (incomingCall == null || incomingCall.isEmpty()) return;

        if ("call.invite".equals(type)) {
            String fromUser = frame.optString("fromUserId", null);
            if (session != null && fromUser != null && fromUser.equals(session.userId)) {
                return;
            }
            if (NativeCallService.hasActive()) return;
            if (incomingCall.equals(ringingCallId)) return;
            ringingCallId = incomingCall;
            NativeCallNotifications.showIncoming(
                this,
                conversation,
                incomingCall,
                frame.optString("media", "audio"),
                frame.optString("fromUsername", null),
                frame.optString("fromDeviceId", null)
            );
            return;
        }

        if ("call.cancelled".equals(type)
            || "call.ended".equals(type)
            || "call.declined".equals(type)
            || "call.accepted".equals(type)) {
            if (incomingCall.equals(ringingCallId)) {
                NativeCallNotifications.cancelIncoming(this, conversation);
                ringingCallId = null;
                try {
                    sendBroadcast(
                        new Intent(NativeCallService.ACTION_FINISHED).setPackage(getPackageName())
                    );
                } catch (RuntimeException ignored) {
                    // 수신 화면 정리만 실패한 경우 통화 상태에는 영향이 없다.
                }
            }
        }
    }

}

