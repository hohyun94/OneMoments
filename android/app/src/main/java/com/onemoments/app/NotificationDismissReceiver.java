package com.onemoments.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import androidx.core.app.NotificationManagerCompat;

/** 메시지 알림 탭은 화면을 열지 않고 알림만 닫는다. */
public final class NotificationDismissReceiver extends BroadcastReceiver {
    static final String EXTRA_TAG = "tag";
    static final String EXTRA_ID = "id";

    @Override
    public void onReceive(Context context, Intent intent) {
        String tag = intent.getStringExtra(EXTRA_TAG);
        int id = intent.getIntExtra(EXTRA_ID, -1);
        if (tag == null || id < 0) return;
        NotificationManagerCompat.from(context).cancel(tag, id);
    }
}