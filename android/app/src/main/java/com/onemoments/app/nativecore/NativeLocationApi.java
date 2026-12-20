package com.onemoments.app.nativecore;

import com.onemoments.app.R;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.Locale;

import android.content.Context;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** 네이티브 위치 공유 API. 세션 쿠키와 CSRF를 기존 NativeAuthClient 저장소에서 재사용한다. */
public final class NativeLocationApi {
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");

    private final Context context;
    private final NativeSecureStore store;
    private final NativeCookieJar cookieJar;
    private final OkHttpClient client;
    private final String baseUrl;
    private final String csrfToken;

    public NativeLocationApi(Context context) {
        this.context = context.getApplicationContext();
        this.store = new NativeSecureStore(this.context);
        this.cookieJar = new NativeCookieJar(store);
        this.baseUrl = this.context.getString(R.string.native_server_url)
            .trim()
            .replaceAll("/+$", "");
        this.client = new OkHttpClient.Builder()
            .cookieJar(cookieJar)
            .followRedirects(true)
            .build();
        NativeSession session = new NativeAuthClient(this.context).currentSession();
        this.csrfToken = session == null ? null : session.csrfToken;
    }

    public JSONArray contacts() throws IOException {
        try {
            return request("GET", "/api/contacts", null).getJSONArray("contacts");
        } catch (JSONException error) {
            throw new IOException("Invalid contacts response", error);
        }
    }

    public JSONArray shares() throws IOException {
        try {
            return request("GET", "/api/location-shares", null).getJSONArray("shares");
        } catch (JSONException error) {
            throw new IOException("Invalid shares response", error);
        }
    }

    public JSONObject shareDetail(String shareId) throws IOException {
        return request("GET", "/api/location-shares/" + shareId, null);
    }

    /** 시청 중인 공유의 최근 포인트(내 기기 봉투 포함). */
    public JSONArray points(String shareId, int limit) throws IOException {
        try {
            int safeLimit = Math.max(1, Math.min(500, limit));
            return request(
                "GET",
                "/api/location-shares/" + shareId + "/points?limit=" + safeLimit,
                null
            ).getJSONArray("points");
        } catch (JSONException error) {
            throw new IOException("Invalid location points response", error);
        }
    }

    /** 로그인 전 공개 설정에서 지도 타일 URL 을 읽는다(없으면 null). */
    public String mapTileUrl() throws IOException {
        String value = request("GET", "/api/auth/config", null).optString("mapTileUrl", "");
        return value == null || value.trim().isEmpty() ? null : value.trim();
    }

    public JSONObject createShare(String viewerUserId, int ttlMinutes) throws IOException {
        JSONObject body = new JSONObject();
        try {
            body.put("viewerUserIds", new JSONArray().put(viewerUserId));
            body.put("ttlMinutes", ttlMinutes);
        } catch (Exception error) {
            throw new IOException("Unable to build location share request", error);
        }
        return request("POST", "/api/location-shares", body.toString());
    }

    public JSONObject postPoint(String shareId, String envelopeJson) throws IOException {
        return request("POST", "/api/location-shares/" + shareId + "/points", envelopeJson);
    }

    public String findUserIdByUsername(String username) throws IOException {
        String wanted = username.trim().toLowerCase(Locale.ROOT);
        JSONArray contacts = contacts();
        for (int index = 0; index < contacts.length(); index += 1) {
            JSONObject contact = contacts.optJSONObject(index);
            if (contact == null) continue;
            if (wanted.equals(contact.optString("username").toLowerCase(Locale.ROOT))) {
                return contact.optString("id", null);
            }
        }
        return null;
    }

    private JSONObject request(String method, String path, String body) throws IOException {
        Request.Builder builder = new Request.Builder()
            .url(baseUrl + path)
            .header("Accept", "application/json");
        if (csrfToken != null && !csrfToken.isEmpty() && !"GET".equals(method)) {
            builder.header("x-csrf-token", csrfToken);
        }
        if (body != null) {
            builder.method(method, RequestBody.create(body, JSON));
        } else {
            builder.method(method, null);
        }
        try (Response response = client.newCall(builder.build()).execute()) {
            String responseBody = response.body() == null ? "" : response.body().string();
            if (!response.isSuccessful()) {
                throw new IOException("HTTP " + response.code() + ": " + responseBody);
            }
            return new JSONObject(responseBody);
        } catch (org.json.JSONException error) {
            throw new IOException("Invalid server response", error);
        }
    }
}
