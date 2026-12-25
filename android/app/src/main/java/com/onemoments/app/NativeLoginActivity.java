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
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.onemoments.app.nativecore.NativeAuthClient;
import com.onemoments.app.nativecore.NativeAuthException;
import com.onemoments.app.nativecore.NativeLocationPermissions;
import com.onemoments.app.nativecore.NativePushRegistrar;
import com.onemoments.app.nativecore.NativeSession;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 네이티브 계정 로그인.
 *
 * 계정 표시와 비밀번호 입력 1개만 표시한다. 계정은 계산기의 sin/cos 트리거에서 전달받는다.
 * 로그인 성공 후에는 백그라운드 서비스를 띄우지 않고, 통화용 푸시 등록과 위치 Worker를 예약한다.
 */
public final class NativeLoginActivity extends AppCompatActivity {
    public static final String EXTRA_ACCOUNT = "onemoments_account";
    private static final int REQUEST_FOREGROUND_PERMISSIONS = 8101;
    private static final int REQUEST_BACKGROUND_LOCATION = 8102;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private TextView accountLabel;
    private EditText passwordField;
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
        accountLabel = findViewById(R.id.native_login_account);
        passwordField = findViewById(R.id.native_login_password);
        submit = findViewById(R.id.native_login_submit);

        account = StealthLoginStore.consumePendingUsername();
        if (account == null) account = getIntent().getStringExtra(EXTRA_ACCOUNT);
        if (account == null || account.trim().isEmpty()) {
            finish();
            return;
        }
        accountLabel.setText(getString(R.string.native_login_account, account));

        submit.setOnClickListener(view -> onSubmit());
        passwordField.setOnEditorActionListener((view, actionId, event) -> {
            if (actionId == android.view.inputmethod.EditorInfo.IME_ACTION_DONE) {
                onSubmit();
                return true;
            }
            return false;
        });
        passwordField.requestFocus();
        passwordField.postDelayed(() -> {
            InputMethodManager keyboard =
                (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (keyboard != null) {
                keyboard.showSoftInput(passwordField, InputMethodManager.SHOW_IMPLICIT);
            }
        }, 150);
    }

    private void onSubmit() {
        clearError();
        InputMethodManager keyboard =
            (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (keyboard != null) {
            keyboard.hideSoftInputFromWindow(passwordField.getWindowToken(), 0);
        }
        String password = passwordField.getText().toString();
        if (password.isEmpty()) {
            showError();
            return;
        }
        submit.setEnabled(false);
        passwordField.setEnabled(false);
        executor.execute(() -> {
            try {
                NativeAuthClient auth = new NativeAuthClient(this);
                NativeSession session = auth.login(account, password);
                runOnUiThread(() -> {
                    if (session != null && !isFinishing()) requestPermissionsAndStart();
                });
            } catch (Exception error) {
                if (error instanceof NativeAuthException
                    && ((NativeAuthException) error).status == 401) {
                    runOnUiThread(() -> {
                        if (isFinishing()) return;
                        // 인증 실패는 화면에 노출하지 않고 계산기로 조용히 돌아간다.
                        passwordField.setText("");
                        returnToCalculator();
                    });
                    return;
                }
                runOnUiThread(() -> {
                    if (isFinishing()) return;
                    submit.setEnabled(true);
                    passwordField.setEnabled(true);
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
        requestBackgroundOrFinish();
    }

    private void requestBackgroundOrFinish() {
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
        finishLogin();
    }

    private void finishLogin() {
        NativePushRegistrar.register(this);
        com.onemoments.app.nativecore.LocationPollScheduler.schedule(this);
        Toast.makeText(this, getString(R.string.native_login_success), Toast.LENGTH_SHORT).show();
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
            // 위치 권한이 거부되면 계산기 화면에서 다시 안내할 수 있게 로그인을 마친다.
            if (!NativeLocationPermissions.hasForeground(this)) {
                finishLogin();
                return;
            }
            requestBackgroundOrFinish();
        } else if (requestCode == REQUEST_BACKGROUND_LOCATION) {
            finishLogin();
        }
    }

    @Override
    public void onBackPressed() {
        returnToCalculator();
    }

    private void returnToCalculator() {
        startActivity(new Intent(this, CalculatorActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        finish();
    }

    private void showError() {
        passwordField.setBackgroundResource(R.drawable.native_input_error);
    }

    private void clearError() {
        passwordField.setBackgroundResource(R.drawable.native_input);
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }
}

