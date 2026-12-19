package com.onemoments.app;

import android.content.Intent;
import android.os.Bundle;
import android.view.WindowManager;

import androidx.activity.EdgeToEdge;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    public static final String EXTRA_UNLOCKED = "onemoments_unlocked";
    private String pendingPath;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 커스텀 플러그인은 super.onCreate 전에 등록한다.
        registerPlugin(NativePushPlugin.class);
        registerPlugin(CallAudioPlugin.class);
        super.onCreate(savedInstanceState);
        // 계산기 셸에서 비밀 코드로 들어온 경우에만 실제 WebView를 유지한다.
        if (!getIntent().getBooleanExtra(EXTRA_UNLOCKED, false)) {
            Intent calculator = new Intent(this, CalculatorActivity.class);
            String pending = getIntent().getStringExtra("onemoments_path");
            if (pending != null) calculator.putExtra(CalculatorActivity.EXTRA_PENDING_PATH, pending);
            startActivity(calculator);
            finish();
            return;
        }
        // 최근 앱 미리보기·스크린샷 차단.
        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        );
        EdgeToEdge.enable(this);
        handleDeepLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLink(intent);
    }

    /** 통화 알림에서 전달된 경로(/c/<id>?call=<callId>)를 WebView 로 연다. */
    private void handleDeepLink(Intent intent) {
        if (intent == null) return;
        String path = intent.getStringExtra("onemoments_path");
        if (path == null) return;
        intent.removeExtra("onemoments_path");
        pendingPath = path;
        applyPendingPath();
    }

    private void applyPendingPath() {
        if (pendingPath == null) return;
        Bridge bridge = getBridge();
        if (bridge == null || bridge.getWebView() == null) return;
        String base = bridge.getServerUrl();
        // 번들 모드(서버 URL 없음)에서는 딥링크를 열지 않는다.
        if (base == null || base.isEmpty()) return;
        String path = pendingPath;
        pendingPath = null;
        bridge
            .getWebView()
            .loadUrl(base + (path.startsWith("/") ? path : "/" + path));
    }
}
