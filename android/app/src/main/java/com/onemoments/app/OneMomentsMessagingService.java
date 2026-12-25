package com.onemoments.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

/**
 * FCM data 메시지를 로컬 알림으로 바꾼다.
 *
 * - `type:"call", kind:"incoming"`: 네이티브 CallStyle 알림 + full-screen 수락/거절 화면.
 * - `kind:"missed"`: 부재중 알림(같은 tag 로 교체).
 * - `kind:"ended"`: 다른 기기에서 받음/종료 — 기존 통화 알림을 제거한다.
 * - `type:"message"`: 새 메시지 알림(기본 채널). 탭하면 `/c/<conversationId>` 로 이동한다.
 *   같은 대화의 알림은 tag 로 교체된다.
 * - payload 에는 대화 ID·callId·미디어·일반 문구만 들어 있다(내용·발신자 없음).
 */
public class OneMomentsMessagingService extends FirebaseMessagingService {
    private static final String CALL_CHANNEL_ID = "onemoments_call";
    private static final int CALL_NOTIFICATION_ID = 7101;
    private static final String MESSAGE_CHANNEL_ID = "onemoments_messages_quiet";
    private static final int MESSAGE_NOTIFICATION_ID = 7102;

    @Override
    public void onNewToken(String token) {
        super.onNewToken(token);
        com.onemoments.app.nativecore.NativePushRegistrar.registerToken(this, token);
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        String type = data.get("type");
        if ("call".equals(type)) {
            handleCall(data);
            return;
        }
        if ("message".equals(type)) {
            handleMessage(data);
        }
    }

    private void handleMessage(Map<String, String> data) {
        String conversationId = data.get("conversationId");
        if (conversationId == null || conversationId.isEmpty()) return;
        String tag = data.getOrDefault("tag", "onemoments-message-" + conversationId);
        // 위장 앱: 알림에도 제품명을 노출하지 않는다.
        String title = getString(R.string.native_message_title);
        String body = getString(R.string.native_message_body);

        ensureMessageChannel();

        Intent dismissIntent = new Intent(this, NotificationDismissReceiver.class)
            .putExtra(NotificationDismissReceiver.EXTRA_TAG, tag)
            .putExtra(NotificationDismissReceiver.EXTRA_ID, MESSAGE_NOTIFICATION_ID);
        PendingIntent pendingIntent = PendingIntent.getBroadcast(
            this,
            6001,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder =
            new NotificationCompat.Builder(this, MESSAGE_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setDefaults(0)
                .setSound(null)
                .setVibrate(null)
                .setVisibility(NotificationCompat.VISIBILITY_SECRET)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent);
        try {
            NotificationManagerCompat.from(this)
                .notify(tag, MESSAGE_NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // 알림 권한이 없으면 조용히 무시한다.
        }
    }

    private void ensureMessageChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        // 이전 기본 중요도 채널이 남아 있으면 정리하고, 새 조용한 채널을 만든다.
        if (manager.getNotificationChannel("onemoments_messages") != null) {
            manager.deleteNotificationChannel("onemoments_messages");
        }
        if (manager.getNotificationChannel(MESSAGE_CHANNEL_ID) != null) return;
        NotificationChannel channel =
            new NotificationChannel(MESSAGE_CHANNEL_ID, "메시지", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("조용한 새 메시지 알림");
        channel.setSound(null, null);
        channel.enableVibration(false);
        channel.setShowBadge(false);
        channel.setLockscreenVisibility(NotificationCompat.VISIBILITY_SECRET);
        manager.createNotificationChannel(channel);
    }

    private void handleCall(Map<String, String> data) {
        String kind = data.get("kind");
        String tag = data.getOrDefault("tag", "onemoments-call");
        String conversationId = data.get("conversationId");
        String callId = data.get("callId");
        NotificationManagerCompat manager = NotificationManagerCompat.from(this);

        if ("incoming".equals(kind) && conversationId != null && callId != null) {
            com.onemoments.app.nativecore.NativeCallNotifications.showIncoming(
                this,
                conversationId,
                callId,
                data.getOrDefault("media", "audio"),
                data.get("callerName"),
                data.get("fromDeviceId")
            );
            return;
        }

        if ("ended".equals(kind) || "missed".equals(kind)) {
            manager.cancel(tag, CALL_NOTIFICATION_ID);
            if (conversationId != null) {
                com.onemoments.app.nativecore.NativeCallNotifications.cancelIncoming(
                    this,
                    conversationId
                );
            }
            finishCallScreen();
            if ("ended".equals(kind)) return;
        }

        String title = getString(R.string.native_call_title);
        String body = "부재중 전화";

        ensureCallChannel();

        Intent intent = new Intent(this, CalculatorActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder =
            new NotificationCompat.Builder(this, CALL_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_phone_call)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent);
        try {
            manager.notify(tag, CALL_NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // 알림 권한이 없으면 조용히 무시한다.
        }
    }

    /** 수신 full-screen Activity가 서비스 없이 떠 있을 수 있으므로 취소/종료 시 닫는다. */
    private void finishCallScreen() {
        try {
            sendBroadcast(
                new Intent(com.onemoments.app.nativecore.NativeCallService.ACTION_FINISHED)
                    .setPackage(getPackageName())
            );
        } catch (RuntimeException ignored) {
            // 브로드캐스트 제한은 화면 정리에만 영향을 준다.
        }
    }

    private void ensureCallChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CALL_CHANNEL_ID) != null) return;
        NotificationChannel channel =
            new NotificationChannel(CALL_CHANNEL_ID, "통화", NotificationManager.IMPORTANCE_HIGH);
        Uri ringtone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        AudioAttributes attributes =
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        channel.setSound(ringtone, attributes);
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
    }
}
