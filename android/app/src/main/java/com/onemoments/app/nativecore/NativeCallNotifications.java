package com.onemoments.app.nativecore;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;

import com.onemoments.app.CalculatorActivity;
import com.onemoments.app.R;

/** 네이티브 통화 알림(수신 벨/통화 중). 문구에는 계정/대화 정보를 넣지 않는다. */
public final class NativeCallNotifications {
    private static final String CHANNEL_INCOMING = "onemoments_native_call_incoming";
    private static final String CHANNEL_ONGOING = "onemoments_native_call_ongoing";
    private static final int INCOMING_ID = 7201;
    public static final int ONGOING_ID = 7202;

    private NativeCallNotifications() {}

    public static void showIncoming(
        Context context,
        String conversationId,
        String callId,
        String media,
        String callerName,
        String fromDeviceId
    ) {
        ensureChannels(context);
        NativeCallRinger.start(context);
        String callerLabel = callerLabel(context, callerName);
        Person caller = new Person.Builder()
            .setName(callerLabel)
            .setImportant(true)
            .build();
        PendingIntent decline = actionIntent(
            context,
            NativeCallService.ACTION_DECLINE,
            conversationId,
            callId,
            media,
            fromDeviceId,
            callerLabel,
            1
        );
        PendingIntent answer = actionIntent(
            context,
            NativeCallService.ACTION_ACCEPT,
            conversationId,
            callId,
            media,
            fromDeviceId,
            callerLabel,
            2
        );
        PendingIntent open = PendingIntent.getActivity(
            context,
            requestCode(callId, 3),
            new Intent(context, CalculatorActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        Intent callScreen = new Intent(context, NativeCallActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(NativeCallService.EXTRA_CONVERSATION_ID, conversationId)
            .putExtra(NativeCallService.EXTRA_CALL_ID, callId)
            .putExtra(NativeCallService.EXTRA_MEDIA, media)
            .putExtra(NativeCallService.EXTRA_CALLER_NAME, callerLabel)
            .putExtra(NativeCallService.EXTRA_FROM_DEVICE_ID, fromDeviceId);
        PendingIntent fullScreen = PendingIntent.getActivity(
            context,
            requestCode(callId, 7),
            callScreen,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        NotificationCompat.Builder builder =
            new NotificationCompat.Builder(context, CHANNEL_INCOMING)
                .setSmallIcon(android.R.drawable.stat_sys_phone_call)
                .setContentTitle(callerLabel)
                .setContentText(context.getString(R.string.native_call_incoming))
                .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer))
                .setContentIntent(open)
                .setFullScreenIntent(fullScreen, true)
                .setDeleteIntent(decline)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setOnlyAlertOnce(false);
        notify(context, tag(conversationId), INCOMING_ID, builder);
    }

    public static void cancelIncoming(Context context, String conversationId) {
        NativeCallRinger.stop();
        cancel(context, tag(conversationId), INCOMING_ID);
    }

    public static void cancelOngoing(Context context, String conversationId) {
        cancel(context, tag(conversationId), ONGOING_ID);
    }

    public static void cancelAll(Context context, String conversationId) {
        cancelIncoming(context, conversationId);
        cancelOngoing(context, conversationId);
    }

    private static PendingIntent actionIntent(
        Context context,
        String action,
        String conversationId,
        String callId,
        String media,
        String fromDeviceId,
        String callerName,
        int offset
    ) {
        Intent intent = new Intent(context, NativeCallService.class)
            .setAction(action)
            .putExtra(NativeCallService.EXTRA_CONVERSATION_ID, conversationId)
            .putExtra(NativeCallService.EXTRA_CALL_ID, callId)
            .putExtra(NativeCallService.EXTRA_MEDIA, media)
            .putExtra(NativeCallService.EXTRA_CALLER_NAME, callerName);
        if (fromDeviceId != null) {
            intent.putExtra(NativeCallService.EXTRA_FROM_DEVICE_ID, fromDeviceId);
        }
        if (!NativeCallService.ACTION_ACCEPT.equals(action)) {
            return PendingIntent.getService(
                context,
                requestCode(callId, offset),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
        }
        return PendingIntent.getForegroundService(
            context,
            requestCode(callId, offset),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private static int requestCode(String callId, int offset) {
        return (callId == null ? 0 : callId.hashCode()) * 10 + offset;
    }

    private static String tag(String conversationId) {
        return "onemoments-native-call-" + (conversationId == null ? "" : conversationId);
    }

    /** 알림/통화 화면에 표시할 발신자 이름. 앱 이름(계산기)은 절대 쓰지 않는다. */
    public static String callerLabel(Context context, String callerName) {
        String trimmed = callerName == null ? "" : callerName.trim();
        return trimmed.isEmpty()
            ? context.getString(R.string.native_call_unknown_caller)
            : trimmed;
    }

    public static Notification buildOngoing(
        Context context,
        String conversationId,
        String callId,
        String callerName,
        boolean muted,
        boolean speaker,
        long connectedAt
    ) {
        ensureChannels(context);
        String callerLabel = callerLabel(context, callerName);
        Person peer = new Person.Builder()
            .setName(callerLabel)
            .setImportant(true)
            .build();
        PendingIntent hangup = actionIntent(
            context,
            NativeCallService.ACTION_END,
            conversationId,
            callId,
            "audio",
            null,
            callerLabel,
            4
        );
        PendingIntent mute = actionIntent(
            context,
            NativeCallService.ACTION_MUTE,
            conversationId,
            callId,
            "audio",
            null,
            callerLabel,
            5
        );
        PendingIntent speakerIntent = actionIntent(
            context,
            NativeCallService.ACTION_SPEAKER,
            conversationId,
            callId,
            "audio",
            null,
            callerLabel,
            6
        );
        Intent activeIntent = new Intent(context, NativeCallActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(NativeCallService.EXTRA_ACTIVE, true)
            .putExtra(NativeCallService.EXTRA_CONVERSATION_ID, conversationId)
            .putExtra(NativeCallService.EXTRA_CALL_ID, callId)
            .putExtra(NativeCallService.EXTRA_MEDIA, "audio")
            .putExtra(NativeCallService.EXTRA_CALLER_NAME, callerLabel);
        PendingIntent openActive = PendingIntent.getActivity(
            context,
            requestCode(callId, 8),
            activeIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        NotificationCompat.Builder builder =
            new NotificationCompat.Builder(context, CHANNEL_ONGOING)
                .setSmallIcon(android.R.drawable.stat_sys_phone_call)
                .setStyle(NotificationCompat.CallStyle.forOngoingCall(peer, hangup))
                .setContentIntent(openActive)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(true)
                .setUsesChronometer(connectedAt > 0)
                .setWhen(connectedAt > 0 ? connectedAt : System.currentTimeMillis())
                .addAction(
                    muted ? android.R.drawable.ic_lock_silent_mode_off
                        : android.R.drawable.ic_lock_silent_mode,
                    "",
                    mute
                )
                .addAction(
                    speaker ? android.R.drawable.ic_lock_silent_mode_off
                        : android.R.drawable.ic_lock_silent_mode,
                    "",
                    speakerIntent
                );
        return builder.build();
    }

    public static void showOngoing(
        Context context,
        String conversationId,
        String callId,
        String callerName,
        boolean muted,
        boolean speaker,
        long connectedAt
    ) {
        ensureChannels(context);
        try {
            NotificationManagerCompat.from(context).notify(
                tag(conversationId),
                ONGOING_ID,
                buildOngoing(context, conversationId, callId, callerName, muted, speaker, connectedAt)
            );
        } catch (SecurityException ignored) {
            // 알림 권한이 없어도 통화는 계속된다.
        }
    }

    private static void notify(
        Context context,
        String tag,
        int id,
        NotificationCompat.Builder builder
    ) {
        try {
            NotificationManagerCompat.from(context).notify(tag, id, builder.build());
        } catch (SecurityException ignored) {
            // 알림 권한이 없으면 통화 서비스는 계속 동작한다.
        }
    }

    private static void cancel(Context context, String tag, int id) {
        try {
            NotificationManagerCompat.from(context).cancel(tag, id);
        } catch (SecurityException ignored) {
            // 권한이 없으면 취소할 알림도 없다.
        }
    }

    private static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        if (manager.getNotificationChannel(CHANNEL_INCOMING) == null) {
            NotificationChannel incoming = new NotificationChannel(
                CHANNEL_INCOMING,
                "알림",
                NotificationManager.IMPORTANCE_HIGH
            );
            incoming.setSound(null, null);
            incoming.enableVibration(false);
            incoming.setLockscreenVisibility(NotificationCompat.VISIBILITY_PUBLIC);
            manager.createNotificationChannel(incoming);
        }
        if (manager.getNotificationChannel(CHANNEL_ONGOING) == null) {
            NotificationChannel ongoing = new NotificationChannel(
                CHANNEL_ONGOING,
                "동기화",
                NotificationManager.IMPORTANCE_LOW
            );
            ongoing.setSound(null, null);
            ongoing.enableVibration(false);
            manager.createNotificationChannel(ongoing);
        }
    }
}

