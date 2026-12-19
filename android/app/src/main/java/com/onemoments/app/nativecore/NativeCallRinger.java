package com.onemoments.app.nativecore;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

/**
 * 수신 통화 벨소리/진동.
 *
 * 알림 채널은 무음으로 두고 여기서 반복 재생한다. 수락·거절·취소·종료 시 반드시 stop 한다.
 */
public final class NativeCallRinger {
    private static final Handler HANDLER = new Handler(Looper.getMainLooper());
    private static final long[] VIBRATION_PATTERN = new long[] { 0, 800, 1_000 };

    private static Ringtone ringtone;
    private static Vibrator vibrator;
    private static boolean ringing;

    private NativeCallRinger() {}

    public static synchronized void start(Context context) {
        if (ringing) return;
        ringing = true;
        Context appContext = context.getApplicationContext();
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            ringtone = RingtoneManager.getRingtone(appContext, uri);
            if (ringtone != null) {
                AudioAttributes attributes = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
                ringtone.setAudioAttributes(attributes);
                if (Build.VERSION.SDK_INT >= 28) ringtone.setLooping(true);
                ringtone.play();
                if (Build.VERSION.SDK_INT < 28) restartRingtone();
            }
        } catch (RuntimeException ignored) {
            ringtone = null;
        }
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                VibratorManager manager = appContext.getSystemService(VibratorManager.class);
                vibrator = manager == null ? null : manager.getDefaultVibrator();
            } else {
                vibrator = (Vibrator) appContext.getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vibrator != null && vibrator.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= 26) {
                    vibrator.vibrate(
                        VibrationEffect.createWaveform(VIBRATION_PATTERN, 1)
                    );
                } else {
                    vibrator.vibrate(VIBRATION_PATTERN, 1);
                }
            }
        } catch (RuntimeException ignored) {
            vibrator = null;
        }
    }

    public static synchronized void stop() {
        ringing = false;
        HANDLER.removeCallbacksAndMessages(null);
        if (ringtone != null) {
            try {
                if (ringtone.isPlaying()) ringtone.stop();
            } catch (RuntimeException ignored) {
                // 이미 정지됨.
            }
            ringtone = null;
        }
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (RuntimeException ignored) {
                // 진동 서비스가 사라짐.
            }
            vibrator = null;
        }
    }

    private static void restartRingtone() {
        HANDLER.postDelayed(() -> {
            synchronized (NativeCallRinger.class) {
                if (!ringing || ringtone == null) return;
                try {
                    if (!ringtone.isPlaying()) {
                        ringtone.play();
                    }
                } catch (RuntimeException ignored) {
                    // 다음 주기에 재시도하지 않는다.
                    return;
                }
                restartRingtone();
            }
        }, 2_000);
    }
}
