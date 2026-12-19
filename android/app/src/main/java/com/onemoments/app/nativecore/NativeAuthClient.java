package com.onemoments.app.nativecore;

import com.onemoments.app.R;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.Locale;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

import android.content.Context;

/**
 * 네이티브 로그인/세션.
 *
 * 기기 키가 없으면 새 X25519/Ed25519 신원과 prekey를 만들어 등록한다.
 * 로그인 성공 시 세션 쿠키는 NativeCookieJar, CSRF/세션 메타데이터는 NativeSecureStore에 저장한다.
 * 네트워크 호출이므로 UI 스레드가 아닌 곳에서 호출한다.
 */
public final class NativeAuthClient {
    private static final String IDENTITY_KEY_PREFIX = "native.identity.";
    private static final String LEGACY_IDENTITY_KEY = "native.identity";
    private static final String SESSION_KEY = "native.session";
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");

    private final NativeSecureStore store;
    private final NativeCookieJar cookieJar;
    private final OkHttpClient client;
    private final String baseUrl;

    public NativeAuthClient(Context context) {
        Context appContext = context.getApplicationContext();
        this.store = new NativeSecureStore(appContext);
        this.cookieJar = new NativeCookieJar(store);
        this.baseUrl = appContext.getString(R.string.native_server_url)
            .trim()
            .replaceAll("/+$", "");
        this.client = new OkHttpClient.Builder()
            .cookieJar(cookieJar)
            .followRedirects(true)
            .build();
    }

    public NativeSession currentSession() {
        String json = store.get(SESSION_KEY);
        if (json == null) return null;
        try {
            return NativeSession.fromJson(json);
        } catch (RuntimeException error) {
            return null;
        }
    }

    public NativeIdentity currentIdentity() {
        NativeSession session = currentSession();
        if (session != null) {
            NativeIdentity scoped = loadIdentity(identityKey(session.username));
            if (scoped != null) return scoped;
        }
        return loadIdentity(LEGACY_IDENTITY_KEY);
    }

    public NativeSession login(String username, String password)
        throws NativeAuthException, IOException {
        String normalized = username.trim().toLowerCase(Locale.ROOT);
        String identityStorageKey = identityKey(normalized);
        NativeIdentity identity = loadIdentity(identityStorageKey);
        if (identity == null) {
            identity = NativeIdentity.generate();
            identity.username = normalized;
            store.put(identityStorageKey, identity.toJson());
        }
        try {
            JSONObject body = new JSONObject();
            body.put("username", normalized);
            body.put("password", password);
            if (identity.deviceId != null && !identity.deviceId.isEmpty()) {
                body.put("deviceId", identity.deviceId);
            } else {
                body.put("device", deviceJson(identity));
            }
            Request request = new Request.Builder()
                .url(baseUrl + "/api/auth/login")
                .header("Accept", "application/json")
                .post(RequestBody.create(body.toString(), JSON))
                .build();
            try (Response response = client.newCall(request).execute()) {
                String responseBody = response.body() == null ? "" : response.body().string();
                if (!response.isSuccessful()) {
                    throw error(response.code(), responseBody);
                }
                JSONObject root = new JSONObject(responseBody);
                JSONObject user = root.getJSONObject("user");
                JSONObject device = root.getJSONObject("device");
                identity.username = normalized;
                identity.userId = user.getString("id");
                identity.deviceId = device.getString("id");
                store.put(identityStorageKey, identity.toJson());
                NativeSession session = new NativeSession(
                    normalized,
                    identity.userId,
                    identity.deviceId,
                    root.optString("csrfToken", ""),
                    root.optString("expiresAt", "")
                );
                store.put(SESSION_KEY, session.toJson());
                return session;
            }
        } catch (NativeAuthException error) {
            throw error;
        } catch (Exception error) {
            throw new IOException("Native login failed", error);
        }
    }

    /** 로그아웃: 세션/쿠키만 지우고 기기 키는 유지한다. */
    public void logout() {
        store.remove(SESSION_KEY);
        cookieJar.clear();
    }

    /** 기기 키까지 폐기한다(다음 로그인에서 새 기기로 등록). */
    public void resetDevice() {
        NativeSession session = currentSession();
        if (session != null) store.remove(identityKey(session.username));
        store.remove(LEGACY_IDENTITY_KEY);
        store.remove(SESSION_KEY);
        cookieJar.clear();
    }

    private NativeIdentity loadIdentity(String key) {
        String json = store.get(key);
        if (json == null) return null;
        try {
            return NativeIdentity.fromJson(json);
        } catch (RuntimeException error) {
            return null;
        }
    }

    private String identityKey(String username) {
        return IDENTITY_KEY_PREFIX + username.trim().toLowerCase(Locale.ROOT);
    }

    public String baseUrl() {
        return baseUrl;
    }

    private JSONObject deviceJson(NativeIdentity identity) throws Exception {
        JSONObject device = new JSONObject();
        device.put("name", "Android native");
        device.put("platform", "android");
        device.put("identityPublicKey", identity.identityPublicKey);
        device.put("signingPublicKey", identity.signingPublicKey);

        JSONObject signedPreKey = new JSONObject();
        signedPreKey.put("id", identity.signedPreKeyId);
        signedPreKey.put("publicKey", identity.signedPreKeyPublicKey);
        signedPreKey.put("signature", identity.signedPreKeySignature);
        device.put("signedPreKey", signedPreKey);

        JSONArray preKeys = new JSONArray();
        for (NativeIdentity.OneTimePreKey key : identity.oneTimePreKeys) {
            JSONObject item = new JSONObject();
            item.put("id", key.id);
            item.put("publicKey", key.publicKey);
            preKeys.put(item);
        }
        device.put("oneTimePreKeys", preKeys);
        return device;
    }

    private NativeAuthException error(int status, String body) {
        String code = "HTTP_" + status;
        String message = "Login failed";
        try {
            JSONObject root = new JSONObject(body);
            code = root.optString("code", code);
            message = root.optString("message", message);
        } catch (Exception ignored) {
            // JSON 이 아니면 상태 코드만 사용한다.
        }
        return new NativeAuthException(status, code, message);
    }
}

