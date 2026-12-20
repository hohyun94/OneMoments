package com.onemoments.app.nativecore;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.TextView;

import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;

import com.onemoments.app.R;

/**
 * 네이티브 통화 화면.
 *
 * - 수신 모드: 받기/거절 버튼만 표시한다.
 * - 통화 중 모드(알림 탭): 종료/음소거/스피커 버튼을 표시한다.
 * 서비스가 통화를 끝내면 브로드캐스트로 화면도 닫는다.
 */
public final class NativeCallActivity extends AppCompatActivity {
    private boolean activeCall;
    private String callerName;
    private BroadcastReceiver finishReceiver;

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
        finishReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                finish();
            }
        };
        ContextCompat.registerReceiver(
            this,
            finishReceiver,
            new IntentFilter(NativeCallService.ACTION_FINISHED),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );

        String conversationId = getIntent().getStringExtra(NativeCallService.EXTRA_CONVERSATION_ID);
        String callId = getIntent().getStringExtra(NativeCallService.EXTRA_CALL_ID);
        String media = getIntent().getStringExtra(NativeCallService.EXTRA_MEDIA);
        String fromDeviceId = getIntent().getStringExtra(NativeCallService.EXTRA_FROM_DEVICE_ID);
        callerName = getIntent().getStringExtra(NativeCallService.EXTRA_CALLER_NAME);
        if (conversationId == null || callId == null) {
            finish();
            return;
        }

        activeCall = getIntent().getBooleanExtra(NativeCallService.EXTRA_ACTIVE, false);
        bindCaller();
        if (activeCall) {
            bindActive(conversationId, callId, media, fromDeviceId);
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
            true,
            true
        ));
        decline.setOnClickListener(view -> sendAction(
            NativeCallService.ACTION_DECLINE,
            conversationId,
            callId,
            media,
            fromDeviceId,
            false,
            true
        ));
    }

    private void bindCaller() {
        TextView caller = findViewById(R.id.native_call_caller);
        TextView status = findViewById(R.id.native_call_status);
        caller.setText(NativeCallNotifications.callerLabel(this, callerName));
        status.setText(
            activeCall ? R.string.native_call_ongoing : R.string.native_call_incoming
        );
    }

    private void bindActive(
        String conversationId,
        String callId,
        String media,
        String fromDeviceId
    ) {
        findViewById(R.id.native_call_incoming).setVisibility(View.GONE);
        findViewById(R.id.native_call_active).setVisibility(View.VISIBLE);

        Button hangup = findViewById(R.id.native_call_hangup);
        Button mute = findViewById(R.id.native_call_mute);
        Button speaker = findViewById(R.id.native_call_speaker);
        hangup.setOnClickListener(view -> sendAction(
            NativeCallService.ACTION_END,
            conversationId,
            callId,
            media,
            fromDeviceId,
            false,
            true
        ));
        mute.setOnClickListener(view -> {
            view.setAlpha(view.getAlpha() < 1f ? 1f : 0.45f);
            sendAction(
                NativeCallService.ACTION_MUTE,
                conversationId,
                callId,
                media,
                fromDeviceId,
                false,
                false
            );
        });
        speaker.setOnClickListener(view -> {
            view.setAlpha(view.getAlpha() < 1f ? 1f : 0.45f);
            sendAction(
                NativeCallService.ACTION_SPEAKER,
                conversationId,
                callId,
                media,
                fromDeviceId,
                false,
                false
            );
        });
    }

    private void sendAction(
        String action,
        String conversationId,
        String callId,
        String media,
        String fromDeviceId,
        boolean foreground,
        boolean finishAfter
    ) {
        Intent intent = new Intent(this, NativeCallService.class)
            .setAction(action)
            .putExtra(NativeCallService.EXTRA_CONVERSATION_ID, conversationId)
            .putExtra(NativeCallService.EXTRA_CALL_ID, callId)
            .putExtra(NativeCallService.EXTRA_MEDIA, media)
            .putExtra(NativeCallService.EXTRA_CALLER_NAME, callerName)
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
        if (finishAfter) finish();
    }

    @Override
    public void onBackPressed() {
        String conversationId = getIntent().getStringExtra(NativeCallService.EXTRA_CONVERSATION_ID);
        String callId = getIntent().getStringExtra(NativeCallService.EXTRA_CALL_ID);
        if (conversationId != null && callId != null) {
            sendAction(
                activeCall ? NativeCallService.ACTION_END : NativeCallService.ACTION_DECLINE,
                conversationId,
                callId,
                getIntent().getStringExtra(NativeCallService.EXTRA_MEDIA),
                getIntent().getStringExtra(NativeCallService.EXTRA_FROM_DEVICE_ID),
                false,
                true
            );
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (finishReceiver != null) {
            try {
                unregisterReceiver(finishReceiver);
            } catch (RuntimeException ignored) {
                // 이미 해제됨.
            }
            finishReceiver = null;
        }
        super.onDestroy();
    }
}
