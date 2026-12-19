package com.onemoments.app.nativecore;

/** 네이티브 인증 실패(HTTP status/code 포함). */
public final class NativeAuthException extends Exception {
    public final int status;
    public final String code;

    public NativeAuthException(int status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
