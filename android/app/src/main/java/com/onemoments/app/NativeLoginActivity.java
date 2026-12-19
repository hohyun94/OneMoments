package com.onemoments.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.onemoments.app.nativecore.NativeAuthClient;
import com.onemoments.app.nativecore.NativeLocationService;
import com.onemoments.app.nativecore.NativeSession;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 네이티브 계정 로그인.
 *
 * 화면 문구 없이 입력 4개와 화살표만 표시한다.
 * 1/2/4번은 가짜, 3번은 비밀번호. 계정은 계산기의 sin/cos 트리거에서 전달받는다.
 * 로그인 성공 시 위치 Foreground Service를 시작하고 화면을 닫는다.
 */
public final class NativeLoginActivity extends AppCompatActivity {
    public static final String EXTRA_ACCOUNT = "onemoments_account";
    private static final int REQUEST_FOREGROUND_PERMISSIONS = 8101;
    private static final int REQUEST_BACKGROUND_LOCATION = 8102;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private EditText field1;
    private EditText field2;
    private EditText field3;
    private EditText field4;
    private Button submit;
    private String account;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        );
        setContentView(R.layout.activity_native_login);
        field1 = findViewById(R.id.native_login_1);
        field2 = findViewById(R.id.native_login_2);
        field3 = findViewById(R.id.native_login_3);
        field4 = findViewById(R.id.native_login_4);
        submit = findViewById(R.id.native_login_submit);

        account = StealthLoginStore.consumePendingUsername();
        if (account == null) account = getIntent().getStringExtra(EXTRA_ACCOUNT);
        if (account == null || account.trim().isEmpty()) {
            finish();
            return;
        }

        submit.setOnClickListener(view -> onSubmit());
        field3.setOnEditorActionListener((view, actionId, event) -> {
            if (actionId == android.view.inputmethod.EditorInfo.IME_ACTION_DONE) {
                onSubmit();
                return true;
            }
            return false;
        });
        field3.requestFocus();
        field3.postDelayed(() -> {
            InputMethodManager keyboard =
                (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (keyboard != null) keyboard.showSoftInput(field3, InputMethodManager.SHOW_IMPLICIT);
        }, 150);
    }

    private void onSubmit() {
        clearError();
        InputMethodManager keyboard =
            (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (keyboard != null) keyboard.hideSoftInputFromWindow(field3.getWindowToken(), 0);
        if (!field1.getText().toString().trim().isEmpty()
            || !field2.getText().toString().trim().isEmpty()
            || !field4.getText().toString().trim().isEmpty()) {
            returnToCalculator();
            return;
        }
        String password = field3.getText().toString();
        if (password.isEmpty()) {
            showError();
            return;
        }
        submit.setEnabled(false);
        field3.setEnabled(false);
        executor.execute(() -> {
            try {
                NativeAuthClient auth = new NativeAuthClient(this);
                NativeSession session = auth.login(account, password);
                runOnUiThread(() -> {
                    if (session != null && !isFinishing()) requestPermissionsAndStart();
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (isFinishing()) return;
                    submit.setEnabled(true);
                    field3.setEnabled(true);
                    showError();
                });
            }
        });
    }

    private void requestPermissionsAndStart() {
        List<String> missing = new ArrayList<>();
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
            != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.RECORD_AUDIO);
        }
        if (!missing.isEmpty()) {
            ActivityCompat.requestPermissions(
                this,
                missing.toArray(new String[0]),
                REQUEST_FOREGROUND_PERMISSIONS
            );
            return;
        }
        requestBackgroundOrStart();
    }

    private void requestBackgroundOrStart() {
        if (Build.VERSION.SDK_INT >= 29
            && ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.ACCESS_BACKGROUND_LOCATION
            ) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(
                this,
                new String[] { Manifest.permission.ACCESS_BACKGROUND_LOCATION },
                REQUEST_BACKGROUND_LOCATION
            );
            return;
        }
        startServiceAndFinish();
    }

    private void startServiceAndFinish() {
        try {
            ContextCompat.startForegroundService(
                this,
                new Intent(this, NativeLocationService.class)
            );
        } catch (Exception ignored) {
            // 백그라운드 시작 제한 시 다음 실행/부팅에서 재시도한다.
        }
        finish();
    }

    @Override
    public void onRequestPermissionsResult(
        int requestCode,
        @NonNull String[] permissions,
        @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_FOREGROUND_PERMISSIONS) {
            requestBackgroundOrStart();
        } else if (requestCode == REQUEST_BACKGROUND_LOCATION) {
            startServiceAndFinish();
        }
    }

    private void returnToCalculator() {
        startActivity(new Intent(this, CalculatorActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        finish();
    }

    private void showError() {
        field1.setBackgroundResource(R.drawable.native_input_error);
        field2.setBackgroundResource(R.drawable.native_input_error);
        field3.setBackgroundResource(R.drawable.native_input_error);
        field4.setBackgroundResource(R.drawable.native_input_error);
    }

    private void clearError() {
        field1.setBackgroundResource(R.drawable.native_input);
        field2.setBackgroundResource(R.drawable.native_input);
        field3.setBackgroundResource(R.drawable.native_input);
        field4.setBackgroundResource(R.drawable.native_input);
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }
}

