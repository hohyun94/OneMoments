package com.onemoments.app.nativecore;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.widget.Button;

import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;

import com.onemoments.app.R;

/**
 * 수신 통화 전체 화면(잠금 화면 포함).
 *
 * 문구 없이 받기/거절 버튼만 표시한다. 버튼은 NativeCallService 로 액션을 넘기고
 * 서비스가 벨소리를 멈추고 시그널링을 처리한다.
 */
public final class NativeCallActivity extends AppCompatActivity {
    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        );
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            );
        }
        setContentView(R.layout.activity_native_call);

        String conversationId = getIntent().getStringExtra(NativeCallService.EXTRA_CONVERSATION_ID);
        String callId = getIntent().getStringExtra(NativeCallService.EXTRA_CALL_ID);
        String media = getIntent().getStringExtra(NativeCallService.EXTRA_MEDIA);
        String fromDeviceId = getIntent().getStringExtra(NativeCallService.EXTRA_FROM_DEVICE_ID);
        if (conversationId == null || callId == null) {
            finish();
            return;
        }

        Button answer = findViewById(R.id.native_call_answer);
        Button decline = findViewById(R.id.native_call_decline);
        answer.setOnClickListener(view -> sendAction(
            NativeCallService.ACTION_ACCEPT,
            conversationId,
            callId,
            media,
            fromDeviceId,
            true
        ));
        decline.setOnClickListener(view -> sendAction(
            NativeCallService.ACTION_DECLINE,
            conversationId,
            callId,
            media,
            fromDeviceId,
            false
        ));
    }

    private void sendAction(
        String action,
        String conversationId,
        String callId,
        String media,
        String fromDeviceId,
        boolean foreground
    ) {
        Intent intent = new Intent(this, NativeCallService.class)
            .setAction(action)
            .putExtra(NativeCallService.EXTRA_CONVERSATION_ID, conversationId)
            .putExtra(NativeCallService.EXTRA_CALL_ID, callId)
            .putExtra(NativeCallService.EXTRA_MEDIA, media)
            .putExtra(NativeCallService.EXTRA_FROM_DEVICE_ID, fromDeviceId);
        try {
            if (foreground) {
                ContextCompat.startForegroundService(this, intent);
            } else {
                startService(intent);
            }
        } catch (RuntimeException ignored) {
            // 백그라운드 시작 제한 시 알림 액션으로 다시 시도할 수 있다.
        }
        finish();
    }

    @Override
    public void onBackPressed() {
        String conversationId = getIntent().getStringExtra(NativeCallService.EXTRA_CONVERSATION_ID);
        String callId = getIntent().getStringExtra(NativeCallService.EXTRA_CALL_ID);
        if (conversationId != null && callId != null) {
            sendAction(
                NativeCallService.ACTION_DECLINE,
                conversationId,
                callId,
                getIntent().getStringExtra(NativeCallService.EXTRA_MEDIA),
                getIntent().getStringExtra(NativeCallService.EXTRA_FROM_DEVICE_ID),
                false
            );
            return;
        }
        super.onBackPressed();
    }
}
