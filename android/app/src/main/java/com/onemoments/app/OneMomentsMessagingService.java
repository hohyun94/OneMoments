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
 * - `type:"call", kind:"incoming"`: 통화 채널(높은 중요도, 벨소리·진동)로 알림 + full-screen intent.
 *   탭하면 `MainActivity` 가 `/c/<conversationId>?call=<callId>` 로 이동해 인앱 수신 화면을 띄운다.
 * - `kind:"missed"`: 부재중 알림(같은 tag 로 교체).
 * - `kind:"ended"`: 다른 기기에서 받음/종료 — 기존 통화 알림을 제거한다.
 * - `type:"message"`: 새 메시지 알림(기본 채널). 탭하면 `/c/<conversationId>` 로 이동한다.
 *   같은 대화의 알림은 tag 로 교체된다.
 * - payload 에는 대화 ID·callId·미디어·일반 문구만 들어 있다(내용·발신자 없음).
 */
public class OneMomentsMessagingService extends FirebaseMessagingService {
    private static final String CALL_CHANNEL_ID = "onemoments_call";
    private static final int CALL_NOTIFICATION_ID = 7101;
    private static final String MESSAGE_CHANNEL_ID = "onemoments_messages";
    private static final int MESSAGE_NOTIFICATION_ID = 7102;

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
        String title = data.getOrDefault("title", "OneMoments");
        String body = data.getOrDefault("body", "새 메시지가 도착했습니다.");

        ensureMessageChannel();

        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra("onemoments_path", "/c/" + conversationId);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            6001,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder =
            new NotificationCompat.Builder(this, MESSAGE_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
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
        if (manager == null || manager.getNotificationChannel(MESSAGE_CHANNEL_ID) != null) return;
        NotificationChannel channel =
            new NotificationChannel(MESSAGE_CHANNEL_ID, "메시지", NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("새 메시지 알림");
        manager.createNotificationChannel(channel);
    }

    private void handleCall(Map<String, String> data) {
        String kind = data.get("kind");
        String tag = data.getOrDefault("tag", "onemoments-call");
        NotificationManagerCompat manager = NotificationManagerCompat.from(this);

        if ("ended".equals(kind)) {
            manager.cancel(tag, CALL_NOTIFICATION_ID);
            return;
        }

        String title = data.getOrDefault("title", "OneMoments");
        String body = data.getOrDefault("body", "통화 알림");
        String conversationId = data.get("conversationId");
        String callId = data.get("callId");
        boolean incoming = "incoming".equals(kind);

        ensureCallChannel();

        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (conversationId != null) {
            String path = "/c/" + conversationId;
            if (callId != null) path += "?call=" + callId;
            intent.putExtra("onemoments_path", path);
        }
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
        if (incoming) {
            builder
                .setFullScreenIntent(pendingIntent, true)
                .setOngoing(true)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC);
        }
        try {
            manager.notify(tag, CALL_NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // 알림 권한이 없으면 조용히 무시한다.
        }
    }

    private void ensureCallChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CALL_CHANNEL_ID) != null) return;
        NotificationChannel channel =
            new NotificationChannel(CALL_CHANNEL_ID, "통화 수신", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("수신 통화 알림");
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
