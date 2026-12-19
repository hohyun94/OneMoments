package com.onemoments.app;

/**
 * 공학용 계산기 식 평가기.
 *
 * 지원: +, -, ×, ÷, ^, 괄호, sin/cos/tan/log/ln/sqrt, π/e, !, %, 음수.
 * 입력은 버튼으로만 만들어진다. 오류가 있으면 IllegalArgumentException 을 던진다.
 */
final class ScientificExpression {
    private final String input;
    private final boolean degrees;
    private int pos;

    private ScientificExpression(String input, boolean degrees) {
        this.input = input;
        this.degrees = degrees;
    }

    static double evaluate(String expression, boolean degrees) {
        ScientificExpression parser = new ScientificExpression(expression, degrees);
        double value = parser.parseExpression();
        parser.skipSpaces();
        if (parser.pos != parser.input.length()) {
            throw new IllegalArgumentException("Unexpected token");
        }
        if (Double.isNaN(value) || Double.isInfinite(value)) {
            throw new IllegalArgumentException("Invalid result");
        }
        return value;
    }

    private double parseExpression() {
        double value = parseTerm();
        while (true) {
            skipSpaces();
            if (match('+')) {
                value += parseTerm();
            } else if (match('-')) {
                value -= parseTerm();
            } else {
                return value;
            }
        }
    }

    private double parseTerm() {
        double value = parseFactor();
        while (true) {
            skipSpaces();
            if (match('×') || match('*')) {
                value *= parseFactor();
            } else if (match('÷') || match('/')) {
                double divisor = parseFactor();
                if (divisor == 0) throw new IllegalArgumentException("Division by zero");
                value /= divisor;
            } else if (startsImplicitFactor()) {
                value *= parseFactor();
            } else {
                return value;
            }
        }
    }

    private double parseFactor() {
        double value = parseUnary();
        skipSpaces();
        if (match('^')) {
            value = Math.pow(value, parseFactor());
        }
        return value;
    }

    private double parseUnary() {
        skipSpaces();
        if (match('+')) return parseUnary();
        if (match('-')) return -parseUnary();
        return parsePostfix();
    }

    private double parsePostfix() {
        double value = parsePrimary();
        while (true) {
            skipSpaces();
            if (match('!')) {
                value = factorial(value);
            } else if (match('%')) {
                value /= 100.0;
            } else {
                return value;
            }
        }
    }

    private double parsePrimary() {
        skipSpaces();
        if (match('(')) {
            double value = parseExpression();
            expect(')');
            return value;
        }
        if (match('π')) return Math.PI;
        if (match('√')) return parseFunctionArg("sqrt");
        if (Character.isLetter(peek())) {
            String name = readName();
            if ("e".equals(name)) return Math.E;
            return parseFunctionArg(name);
        }
        return parseNumber();
    }

    private double parseFunctionArg(String name) {
        skipSpaces();
        expect('(');
        double argument = parseExpression();
        expect(')');
        switch (name) {
            case "sin":
                return Math.sin(degrees ? Math.toRadians(argument) : argument);
            case "cos":
                return Math.cos(degrees ? Math.toRadians(argument) : argument);
            case "tan":
                return Math.tan(degrees ? Math.toRadians(argument) : argument);
            case "log":
                return Math.log10(argument);
            case "ln":
                return Math.log(argument);
            case "sqrt":
                return Math.sqrt(argument);
            default:
                throw new IllegalArgumentException("Unknown function");
        }
    }

    private double parseNumber() {
        skipSpaces();
        int start = pos;
        boolean dot = false;
        while (pos < input.length()) {
            char c = input.charAt(pos);
            if (Character.isDigit(c)) {
                pos++;
            } else if (c == '.' && !dot) {
                dot = true;
                pos++;
            } else {
                break;
            }
        }
        if (start == pos) throw new IllegalArgumentException("Number expected");
        try {
            return Double.parseDouble(input.substring(start, pos));
        } catch (NumberFormatException error) {
            throw new IllegalArgumentException("Invalid number", error);
        }
    }

    private boolean startsImplicitFactor() {
        skipSpaces();
        char c = peek();
        return Character.isDigit(c) || c == '.' || c == '(' || c == 'π' || c == '√'
            || Character.isLetter(c);
    }

    private double factorial(double value) {
        if (value < 0 || value > 170 || Math.rint(value) != value) {
            throw new IllegalArgumentException("Invalid factorial");
        }
        double result = 1;
        for (int i = 2; i <= (int) value; i++) {
            result *= i;
        }
        return result;
    }

    private String readName() {
        int start = pos;
        while (pos < input.length() && Character.isLetter(input.charAt(pos))) {
            pos++;
        }
        return input.substring(start, pos);
    }

    private void skipSpaces() {
        while (pos < input.length() && Character.isWhitespace(input.charAt(pos))) {
            pos++;
        }
    }

    private boolean match(char expected) {
        skipSpaces();
        if (pos < input.length() && input.charAt(pos) == expected) {
            pos++;
            return true;
        }
        return false;
    }

    private void expect(char expected) {
        if (!match(expected)) throw new IllegalArgumentException("Expected " + expected);
    }

    private char peek() {
        return pos < input.length() ? input.charAt(pos) : '\0';
    }
}

