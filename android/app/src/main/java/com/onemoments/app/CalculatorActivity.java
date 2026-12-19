package com.onemoments.app;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import java.math.BigDecimal;
import java.math.RoundingMode;

/**
 * 위장 런처 화면.
 *
 * 평범한 계산기로 보이지만, 빌드 시 넣은 비밀 숫자 코드를 입력하고 {@code =} 를 누르면
 * 실제 OneMoments WebView(MainActivity)를 연다. 계산기는 실제로 동작해야 자연스러우므로
 * 사칙연산·퍼센트·부호 전환을 지원한다.
 */
public class CalculatorActivity extends AppCompatActivity implements View.OnClickListener {
    public static final String EXTRA_PENDING_PATH = "onemoments_pending_path";

    private TextView display;
    private String entry = "0";
    private double stored = 0;
    private String operator = null;
    private boolean resetEntry = true;
    private final StringBuilder secretBuffer = new StringBuilder();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_calculator);
        display = findViewById(R.id.calculator_display);
        int[] ids = {
            R.id.calculator_clear, R.id.calculator_sign, R.id.calculator_percent,
            R.id.calculator_divide, R.id.calculator_7, R.id.calculator_8,
            R.id.calculator_9, R.id.calculator_multiply, R.id.calculator_4,
            R.id.calculator_5, R.id.calculator_6, R.id.calculator_minus,
            R.id.calculator_1, R.id.calculator_2, R.id.calculator_3,
            R.id.calculator_plus, R.id.calculator_0, R.id.calculator_dot,
            R.id.calculator_equals,
        };
        for (int id : ids) findViewById(id).setOnClickListener(this);
        render(entry);
    }

    @Override
    public void onClick(View view) {
        Object tag = view.getTag();
        if (tag == null) return;
        String key = String.valueOf(tag);
        if (key.matches("[0-9]")) {
            onDigit(key);
        } else if (".".equals(key)) {
            onDecimal();
        } else if ("C".equals(key)) {
            clear();
        } else if ("±".equals(key)) {
            toggleSign();
        } else if ("%".equals(key)) {
            percent();
        } else if ("=".equals(key)) {
            equals();
        } else if ("+".equals(key) || "-".equals(key) || "×".equals(key) || "÷".equals(key)) {
            applyOperator(key);
        }
    }

    private void onDigit(String digit) {
        if (resetEntry) {
            entry = digit;
            resetEntry = false;
        } else if ("0".equals(entry)) {
            entry = digit;
        } else if (entry.length() < 16) {
            entry += digit;
        }
        secretBuffer.append(digit);
        if (secretBuffer.length() > 32) {
            secretBuffer.delete(0, secretBuffer.length() - 32);
        }
        render(entry);
    }

    private void onDecimal() {
        if (resetEntry) {
            entry = "0.";
            resetEntry = false;
        } else if (!entry.contains(".")) {
            entry += ".";
        }
        secretBuffer.setLength(0);
        render(entry);
    }

    private void applyOperator(String nextOperator) {
        double current = parse(entry);
        if (operator != null) {
            stored = apply(stored, current, operator);
            entry = format(stored);
        } else {
            stored = current;
        }
        operator = nextOperator;
        resetEntry = true;
        secretBuffer.setLength(0);
        render(entry);
    }

    private void equals() {
        if (secretBuffer.length() > 0 && secretBuffer.toString().equals(secretCode())) {
            openRealApp();
            return;
        }
        if (operator != null) {
            double result = apply(stored, parse(entry), operator);
            entry = format(result);
            stored = result;
            operator = null;
        }
        resetEntry = true;
        secretBuffer.setLength(0);
        render(entry);
    }

    private void percent() {
        entry = format(parse(entry) / 100.0);
        resetEntry = true;
        secretBuffer.setLength(0);
        render(entry);
    }

    private void toggleSign() {
        if (!"0".equals(entry)) {
            entry = entry.startsWith("-") ? entry.substring(1) : "-" + entry;
        }
        resetEntry = true;
        secretBuffer.setLength(0);
        render(entry);
    }

    private void clear() {
        entry = "0";
        stored = 0;
        operator = null;
        resetEntry = true;
        secretBuffer.setLength(0);
        render(entry);
    }

    private void render(String value) {
        if (display != null) display.setText(value);
    }

    private String secretCode() {
        String code = getString(R.string.calculator_secret_code).trim();
        return code.isEmpty() ? "2580" : code;
    }

    private double parse(String value) {
        try {
            return Double.parseDouble(value);
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private double apply(double left, double right, String op) {
        switch (op) {
            case "+":
                return left + right;
            case "-":
                return left - right;
            case "×":
                return left * right;
            case "÷":
                return right == 0 ? Double.NaN : left / right;
            default:
                return right;
        }
    }

    private String format(double value) {
        if (Double.isNaN(value) || Double.isInfinite(value)) return "Error";
        BigDecimal decimal = BigDecimal.valueOf(value).stripTrailingZeros();
        String text = decimal.toPlainString();
        if (text.length() > 18) {
            text = BigDecimal.valueOf(value)
                .setScale(8, RoundingMode.HALF_UP)
                .stripTrailingZeros()
                .toPlainString();
        }
        return text.length() > 18 ? text.substring(0, 18) : text;
    }

    /** 비밀 코드 일치: 실제 앱을 열고 계산기 화면은 백스택에서 제거한다. */
    private void openRealApp() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.putExtra(MainActivity.EXTRA_UNLOCKED, true);
        String pendingPath = getIntent().getStringExtra(EXTRA_PENDING_PATH);
        if (pendingPath != null) intent.putExtra("onemoments_path", pendingPath);
        startActivity(intent);
        finish();
    }
}

