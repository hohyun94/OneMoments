package com.onemoments.app;

import android.Manifest;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.GridLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;

import com.onemoments.app.nativecore.NativeAuthClient;
import com.onemoments.app.nativecore.NativeCallService;
import com.onemoments.app.nativecore.NativeLocationPermissions;
import com.onemoments.app.nativecore.NativeLocationService;
import com.onemoments.app.nativecore.NativeLocationViewerActivity;
import com.onemoments.app.nativecore.NativeSession;
import com.onemoments.app.nativecore.NativeUpdateChecker;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.Locale;

/**
 * 공학용 계산기로 위장한 런처.
 *
 * - 5열 과학 함수 키패드(삼각·로그·루트·제곱·상수·괄호)를 제공한다.
 * - 빌드 시 넣은 비밀 숫자 코드를 입력하고 {@code =} 를 누르면 실제 앱을 연다.
 * - 계산기는 실제로 동작해야 자연스러우므로 식 전체를 평가한다.
 */
public class CalculatorActivity extends AppCompatActivity implements View.OnClickListener {
    private TextView display;
    private TextView expressionView;
    private Button angleButton;
    private final StringBuilder expression = new StringBuilder();
    private final StringBuilder secretBuffer = new StringBuilder();
    private final StringBuilder accountCode = new StringBuilder();
    private boolean degrees = true;
    private boolean justEvaluated = false;
    private String armedAccount = null;
    private String history = "";
    private boolean locationDialogShown = false;
    private boolean backgroundDialogShown = false;
    private static final String ACCOUNT_CODE = "135246";
    private static final String SIN_ACCOUNT_USERNAME = "one";
    private static final String COS_ACCOUNT_USERNAME = "ssuhan";
    /** 테스트용 세 번째 계정: tan + 계정 코드. */
    private static final String TAN_ACCOUNT_USERNAME = "two";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_scientific_calculator);
        display = findViewById(R.id.calculator_display);
        expressionView = findViewById(R.id.calculator_expression);
        GridLayout grid = findViewById(R.id.calculator_keys);
        buildKeypad(grid);
        render();
        com.onemoments.app.nativecore.NativeLocationReader.readLatestAsync(this);
        NativeUpdateChecker.check(this);
    }

    @Override
    protected void onStart() {
        super.onStart();
        // 앱이 포그라운드로 올라올 때마다 즉시 1회 위치 전송을 예약한다.
        com.onemoments.app.nativecore.LocationPollScheduler.schedule(this);
        maybePromptForLocationPermissions();
    }

    /**
     * 로그인 세션이 있는데 위치 권한이 없으면 앱 화면에서 바로 안내한다.
     * 네이티브 로그인 때 권한 창을 놓쳤거나 기존 세션으로 실행한 경우를 보완한다.
     */
    private void maybePromptForLocationPermissions() {
        NativeAuthClient auth = new NativeAuthClient(this);
        if (auth.currentSession() == null) return;
        if (NativeLocationPermissions.hasForeground(this)) {
            if (!NativeLocationPermissions.hasBackground(this)) showBackgroundLocationPrompt();
            return;
        }
        if (locationDialogShown) return;
        locationDialogShown = true;
        new AlertDialog.Builder(this)
            .setTitle(R.string.native_location_permission_title)
            .setMessage(R.string.native_location_permission_message)
            .setPositiveButton(
                R.string.native_location_permission_allow,
                (dialog, which) -> NativeLocationPermissions.requestForeground(this)
            )
            .setNeutralButton(
                R.string.native_location_permission_settings,
                (dialog, which) -> NativeLocationPermissions.openAppSettings(this)
            )
            .setNegativeButton(R.string.native_location_permission_later, null)
            .show();
    }

    private void showBackgroundLocationPrompt() {
        if (backgroundDialogShown) return;
        backgroundDialogShown = true;
        new AlertDialog.Builder(this)
            .setTitle(R.string.native_location_background_title)
            .setMessage(R.string.native_location_background_message)
            .setPositiveButton(
                R.string.native_location_permission_settings,
                (dialog, which) -> NativeLocationPermissions.openAppSettings(this)
            )
            .setNegativeButton(R.string.native_location_permission_later, null)
            .show();
    }

    @Override
    public void onRequestPermissionsResult(
        int requestCode,
        @NonNull String[] permissions,
        @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == NativeLocationPermissions.REQUEST_FOREGROUND) {
            if (!NativeLocationPermissions.hasForeground(this)) {
                Toast.makeText(
                    this,
                    R.string.native_location_permission_denied,
                    Toast.LENGTH_LONG
                ).show();
                new AlertDialog.Builder(this)
                    .setTitle(R.string.native_location_permission_title)
                    .setMessage(R.string.native_location_permission_message)
                    .setPositiveButton(
                        R.string.native_location_permission_settings,
                        (dialog, which) -> NativeLocationPermissions.openAppSettings(this)
                    )
                    .setNegativeButton(R.string.native_location_permission_later, null)
                    .show();
                return;
            }
            if (!NativeLocationPermissions.hasBackground(this)) showBackgroundLocationPrompt();
            com.onemoments.app.nativecore.LocationPollScheduler.schedule(this);
        } else if (requestCode == NativeLocationPermissions.REQUEST_BACKGROUND) {
            if (!NativeLocationPermissions.hasBackground(this)) showBackgroundLocationPrompt();
        }
    }

    private void buildKeypad(GridLayout grid) {
        grid.setColumnCount(5);
        grid.setRowCount((KEYS.length + 4) / 5);
        for (int index = 0; index < KEYS.length; index++) {
            String[] spec = KEYS[index];
            int row = index / 5;
            int col = index % 5;
            Button button = new Button(this);
            button.setText(spec[0]);
            button.setTag(spec[1]);
            button.setAllCaps(false);
            button.setGravity(Gravity.CENTER);
            button.setIncludeFontPadding(false);
            button.setPadding(0, 0, 0, 0);
            button.setMinWidth(0);
            button.setMinimumWidth(0);
            button.setMinHeight(0);
            button.setMinimumHeight(0);
            button.setStateListAnimator(null);
            applyKeyStyle(button, spec[2]);
            if ("angle".equals(spec[1])) angleButton = button;
            if ("equals".equals(spec[1])) {
                // 숨겨진 발신 통화: '=' 키를 길게 누르면 상대를 고른다.
                button.setOnLongClickListener(view -> {
                    showCallTargets();
                    return true;
                });
            }
            GridLayout.LayoutParams params = new GridLayout.LayoutParams(
                GridLayout.spec(row, 1, 1f),
                GridLayout.spec(col, 1, 1f)
            );
            params.width = 0;
            params.height = 0;
            params.setMargins(3, 3, 3, 3);
            button.setLayoutParams(params);
            button.setOnClickListener(this);
            grid.addView(button);
        }
    }

    private void applyKeyStyle(Button button, String type) {
        int background;
        int text;
        float size;
        switch (type) {
            case "func":
                background = R.color.calculator_function;
                text = R.color.calculator_function_text;
                size = 13;
                break;
            case "toggle":
                background = R.color.calculator_toggle;
                text = R.color.calculator_toggle_text;
                size = 11;
                break;
            case "op":
                background = R.color.calculator_operator;
                text = R.color.calculator_operator_text;
                size = 20;
                break;
            case "action":
                background = R.color.calculator_action;
                text = R.color.calculator_action_text;
                size = 16;
                break;
            default:
                background = R.color.calculator_key;
                text = R.color.calculator_key_text;
                size = 20;
                break;
        }
        button.setBackgroundTintList(ColorStateList.valueOf(ContextCompat.getColor(this, background)));
        button.setTextColor(ContextCompat.getColor(this, text));
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
    }

    @Override
    public void onClick(View view) {
        String tag = String.valueOf(view.getTag());
        if ("sin".equals(tag)) {
            armedAccount = SIN_ACCOUNT_USERNAME;
            accountCode.setLength(0);
        } else if ("cos".equals(tag)) {
            armedAccount = COS_ACCOUNT_USERNAME;
            accountCode.setLength(0);
        } else if ("tan".equals(tag)) {
            armedAccount = TAN_ACCOUNT_USERNAME;
            accountCode.setLength(0);
        } else if (armedAccount != null && !tag.matches("[0-9]")) {
            armedAccount = null;
            accountCode.setLength(0);
        }
        switch (tag) {
            case "angle":
                toggleAngle();
                return;
            case "back":
                backspace();
                return;
            case "clear":
                clear();
                return;
            case "equals":
                equals();
                return;
            case "sign":
                toggleSign();
                return;
            case "sin":
            case "cos":
            case "tan":
            case "log":
            case "ln":
                applyFunction(tag);
                return;
            case "sqrt":
                applyFunction("sqrt");
                return;
            case "square":
                applyFunction("square");
                return;
            case "inv":
                applyFunction("inv");
                return;
            case "π":
            case "e":
                appendConstant(tag);
                return;
            case "(":
            case ")":
            case "!":
            case "%":
                appendSymbol(tag);
                return;
            default:
                break;
        }
        if (tag.matches("[0-9]")) {
            digit(tag);
            return;
        }
        if (".".equals(tag)) {
            decimal();
            return;
        }
        if ("+".equals(tag) || "-".equals(tag) || "×".equals(tag) || "÷".equals(tag) || "^".equals(tag)) {
            operator(tag);
        }
    }

    private static final String[][] KEYS = {
        {"DEG", "angle", "toggle"},
        {"sin", "sin", "func"},
        {"cos", "cos", "func"},
        {"tan", "tan", "func"},
        {"⌫", "back", "action"},
        {"log", "log", "func"},
        {"ln", "ln", "func"},
        {"√", "sqrt", "func"},
        {"x²", "square", "func"},
        {"1/x", "inv", "func"},
        {"(", "(", "func"},
        {")", ")", "func"},
        {"xʸ", "^", "func"},
        {"π", "π", "func"},
        {"!", "!", "func"},
        {"7", "7", "digit"},
        {"8", "8", "digit"},
        {"9", "9", "digit"},
        {"÷", "÷", "op"},
        {"C", "clear", "action"},
        {"4", "4", "digit"},
        {"5", "5", "digit"},
        {"6", "6", "digit"},
        {"×", "×", "op"},
        {"%", "%", "action"},
        {"1", "1", "digit"},
        {"2", "2", "digit"},
        {"3", "3", "digit"},
        {"−", "-", "op"},
        {"e", "e", "func"},
        {"0", "0", "digit"},
        {".", ".", "digit"},
        {"±", "sign", "func"},
        {"+", "+", "op"},
        {"=", "equals", "op"}
    };

    private void digit(String value) {
        if (armedAccount != null) {
            accountCode.append(value);
            String candidate = accountCode.toString();
            if (!ACCOUNT_CODE.startsWith(candidate)) {
                armedAccount = null;
                accountCode.setLength(0);
            } else if (candidate.equals(ACCOUNT_CODE)) {
                String account = armedAccount;
                armedAccount = null;
                accountCode.setLength(0);
                openRealApp(account);
                return;
            }
        }
        if (justEvaluated || "Error".contentEquals(expression)) {
            expression.setLength(0);
            history = "";
            justEvaluated = false;
        }
        expression.append(value);
        secretBuffer.append(value);
        if (secretBuffer.length() > 32) {
            secretBuffer.delete(0, secretBuffer.length() - 32);
        }
        render();
    }

    private void decimal() {
        if (justEvaluated || "Error".contentEquals(expression)) {
            expression.setLength(0);
            history = "";
            justEvaluated = false;
        }
        if (expression.length() == 0 || isOperator(expression.charAt(expression.length() - 1))) {
            expression.append("0.");
        } else if (expression.charAt(expression.length() - 1) != '.') {
            expression.append('.');
        }
        secretBuffer.setLength(0);
        render();
    }

    private void operator(String op) {
        if (justEvaluated) {
            history = "";
            justEvaluated = false;
        }
        if ("Error".contentEquals(expression)) {
            expression.setLength(0);
        }
        if (expression.length() == 0) {
            if ("-".equals(op)) {
                expression.append('-');
                secretBuffer.setLength(0);
                render();
                return;
            }
            expression.append('0');
        }
        char last = expression.charAt(expression.length() - 1);
        if (isOperator(last)) {
            expression.setCharAt(expression.length() - 1, op.charAt(0));
        } else {
            expression.append(op);
        }
        secretBuffer.setLength(0);
        render();
    }

    private void appendSymbol(String symbol) {
        if (justEvaluated) {
            if ("(".equals(symbol)) {
                expression.setLength(0);
                history = "";
            }
            justEvaluated = false;
        }
        if ((")".equals(symbol) || "!".equals(symbol) || "%".equals(symbol))
            && expression.length() == 0) {
            return;
        }
        expression.append(symbol);
        secretBuffer.setLength(0);
        render();
    }

    private void appendConstant(String constant) {
        if (justEvaluated || "Error".contentEquals(expression)) {
            expression.setLength(0);
            history = "";
            justEvaluated = false;
        }
        expression.append(constant);
        secretBuffer.setLength(0);
        render();
    }

    private void applyFunction(String name) {
        if ("Error".contentEquals(expression)) {
            expression.setLength(0);
            history = "";
        }
        if (justEvaluated) {
            history = "";
            justEvaluated = false;
        }
        String inner = expression.toString();
        boolean empty = inner.isEmpty() || endsWithOperatorOrOpen(inner);
        if ("square".equals(name)) {
            expression.setLength(0);
            if (empty) {
                expression.append("0^2");
            } else {
                expression.append('(').append(inner).append(")^2");
            }
        } else if ("inv".equals(name)) {
            expression.setLength(0);
            if (empty) {
                expression.append("1/");
            } else {
                expression.append("1/(").append(inner).append(')');
            }
        } else {
            String prefix = "sqrt".equals(name) ? "√(" : name + "(";
            if (empty) {
                expression.append(prefix);
            } else {
                expression.setLength(0);
                expression.append(prefix).append(inner).append(')');
            }
        }
        secretBuffer.setLength(0);
        render();
    }

    private void toggleAngle() {
        degrees = !degrees;
        if (angleButton != null) angleButton.setText(degrees ? "DEG" : "RAD");
        secretBuffer.setLength(0);
    }

    private void backspace() {
        if (expression.length() == 0) return;
        if ("Error".contentEquals(expression)) {
            clear();
            return;
        }
        expression.deleteCharAt(expression.length() - 1);
        history = "";
        justEvaluated = false;
        secretBuffer.setLength(0);
        render();
    }

    private void clear() {
        expression.setLength(0);
        history = "";
        justEvaluated = false;
        secretBuffer.setLength(0);
        armedAccount = null;
        accountCode.setLength(0);
        render();
    }


    private void toggleSign() {
        if (justEvaluated) {
            history = "";
            justEvaluated = false;
        }
        if (expression.length() == 0) {
            expression.append('-');
        } else {
            char last = expression.charAt(expression.length() - 1);
            if (isOperator(last) || last == '(') {
                expression.append('-');
            } else {
                int start = expression.length();
                while (start > 0) {
                    char c = expression.charAt(start - 1);
                    if (Character.isDigit(c) || c == '.') {
                        start--;
                    } else {
                        break;
                    }
                }
                if (start > 0 && expression.charAt(start - 1) == '-') {
                    expression.deleteCharAt(start - 1);
                } else {
                    expression.insert(start, '-');
                }
            }
        }
        secretBuffer.setLength(0);
        render();
    }

    private void equals() {
        if (expression.length() == 0 || justEvaluated) return;

        String input = expression.toString();
        if (input.equals(secretCode())) {
            expression.setLength(0);
            history = "";
            justEvaluated = false;
            secretBuffer.setLength(0);
            render();
            startActivity(new Intent(this, NativeLocationViewerActivity.class));
            return;
        }
        try {
            double value = ScientificExpression.evaluate(input, degrees);
            String result = format(value);
            history = input;
            expression.setLength(0);
            expression.append(result);
            justEvaluated = true;
        } catch (RuntimeException error) {
            history = input;
            expression.setLength(0);
            expression.append("Error");
            justEvaluated = true;
        }
        secretBuffer.setLength(0);
        render();
    }

    private void render() {
        if (display != null) {
            display.setText(expression.length() == 0 ? "0" : expression.toString());
        }
        if (expressionView != null) {
            expressionView.setText(history.isEmpty() ? "" : history + " =");
        }
    }

    private String secretCode() {
        String code = getString(R.string.calculator_secret_code).trim();
        return code.isEmpty() ? "2580" : code;
    }

    private String format(double value) {
        if (Double.isNaN(value) || Double.isInfinite(value)) return "Error";
        if (value == 0) return "0";
        if (Math.abs(value) >= 1e12 || Math.abs(value) < 1e-9) {
            return String.format(Locale.US, "%.8E", value);
        }
        BigDecimal decimal = BigDecimal.valueOf(value).stripTrailingZeros();
        String text = decimal.toPlainString();
        if (text.length() > 16) {
            decimal = BigDecimal.valueOf(value)
                .setScale(8, RoundingMode.HALF_UP)
                .stripTrailingZeros();
            text = decimal.toPlainString();
        }
        return text.length() > 16 ? text.substring(0, 16) : text;
    }

    private boolean isOperator(char c) {
        return c == '+' || c == '-' || c == '×' || c == '÷' || c == '^';
    }

    private boolean endsWithOperatorOrOpen(String value) {
        if (value.isEmpty()) return true;
        char last = value.charAt(value.length() - 1);
        return isOperator(last) || last == '(';
    }

    /** 숨겨진 발신 대상 선택 — 테스트 계정 one/ssuhan/two 상호 통화. */
    private void showCallTargets() {
        NativeSession session = new NativeAuthClient(this).currentSession();
        if (session == null) return;
        String self = session.username == null ? "" : session.username.toLowerCase(Locale.ROOT);
        ArrayList<String> targets = new ArrayList<>();
        for (String candidate : new String[] { "one", "ssuhan", "two" }) {
            if (!candidate.equals(self)) targets.add(candidate);
        }
        new AlertDialog.Builder(this)
            .setItems(
                targets.toArray(new String[0]),
                (dialog, which) -> startCall(targets.get(which))
            )
            .show();
    }

    private void startCall(String peerUsername) {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        try {
            ContextCompat.startForegroundService(
                this,
                new Intent(this, NativeCallService.class)
                    .setAction(NativeCallService.ACTION_CALL)
                    .putExtra(NativeCallService.EXTRA_PEER_USERNAME, peerUsername)
            );
        } catch (RuntimeException ignored) {
            // 백그라운드 시작 제한 시 알림/로그인 화면에서 재시도한다.
        }
    }

    /** 비밀 코드 일치: 실제 앱을 열고 계산기 화면은 백스택에서 제거한다. */
    private void openRealApp() {
        openRealApp(null);
    }

    private void openRealApp(String accountUsername) {
        if (accountUsername != null) {
            StealthLoginStore.setPendingUsername(accountUsername);
        }
        Intent intent = new Intent(this, NativeLoginActivity.class);
        intent.putExtra(NativeLoginActivity.EXTRA_ACCOUNT, accountUsername);
        startActivity(intent);
        finish();
    }
}

