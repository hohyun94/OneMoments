package com.onemoments.app.nativecore;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import androidx.core.content.ContextCompat;

/** 재부팅 후 로그인 세션이 있으면 위치 서비스를 다시 시작한다. */
public final class NativeBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        NativeAuthClient auth = new NativeAuthClient(context);
        if (auth.currentSession() == null) return;
        try {
            ContextCompat.startForegroundService(
                context,
                new Intent(context, NativeLocationService.class)
            );
        } catch (Exception ignored) {
            // Android 12+ 백그라운드 시작 제한/권한이 없으면 다음 앱 실행 때 시작된다.
        }
    }
}
