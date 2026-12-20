package com.onemoments.app.nativecore;

import com.onemoments.app.R;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import android.content.Context;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * 네이티브 통화 부트스트랩/푸시 토큰 API.
 *
 * 세션 쿠키와 CSRF 는 {@link NativeAuthClient} 가 저장한 것을 그대로 쓴다.
 * ICE 서버(TURN 자격증명)는 서버가 짧은 만료로 내려주므로 필요할 때마다 새로 받는다.
 */
public final class NativeCallApi {
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");

    public static final class IceServer {
        public final List<String> urls;
        public final String username;
        public final String credential;

        IceServer(List<String> urls, String username, String credential) {
            this.urls = urls;
            this.username = username;
            this.credential = credential;
        }
    }

    public static final class CallConfig {
        public final boolean enabled;
        public final boolean videoEnabled;
        public final int ringTimeoutSeconds;
        public final List<IceServer> iceServers;

        CallConfig(
            boolean enabled,
            boolean videoEnabled,
            int ringTimeoutSeconds,
            List<IceServer> iceServers
        ) {
            this.enabled = enabled;
            this.videoEnabled = videoEnabled;
            this.ringTimeoutSeconds = ringTimeoutSeconds;
            this.iceServers = iceServers;
        }
    }

    private final NativeSecureStore store;
    private final NativeCookieJar cookieJar;
    private final OkHttpClient client;
    private final String baseUrl;
    private final String csrfToken;

    public NativeCallApi(Context context) {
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
        NativeSession session = new NativeAuthClient(appContext).currentSession();
        this.csrfToken = session == null ? null : session.csrfToken;
    }

    /** 서버가 통화를 켜 두었는지와 ICE 서버 목록을 가져온다. */
    public CallConfig callConfig() throws IOException {
        try {
            JSONObject root = request("GET", "/api/call/config", null);
            JSONArray rawServers = root.optJSONArray("iceServers");
            List<IceServer> servers = new ArrayList<>();
            if (rawServers != null) {
                for (int index = 0; index < rawServers.length(); index += 1) {
                    JSONObject server = rawServers.optJSONObject(index);
                    if (server == null) continue;
                    List<String> urls = new ArrayList<>();
                    Object rawUrls = server.opt("urls");
                    if (rawUrls instanceof JSONArray) {
                        JSONArray array = (JSONArray) rawUrls;
                        for (int urlIndex = 0; urlIndex < array.length(); urlIndex += 1) {
                            String url = array.optString(urlIndex, "");
                            if (!url.isEmpty()) urls.add(url);
                        }
                    } else if (rawUrls instanceof String && !((String) rawUrls).isEmpty()) {
                        urls.add((String) rawUrls);
                    }
                    if (urls.isEmpty()) continue;
                    String username = server.optString("username", null);
                    String credential = server.optString("credential", null);
                    servers.add(
                        new IceServer(Collections.unmodifiableList(urls), username, credential)
                    );
                }
            }
            return new CallConfig(
                root.optBoolean("enabled", false),
                root.optBoolean("videoEnabled", false),
                root.optInt("ringTimeoutSeconds", 30),
                Collections.unmodifiableList(servers)
            );
        } catch (RuntimeException error) {
            throw new IOException("Invalid call config response", error);
        }
    }

    /** 발신 초대를 보낼 상대 기기 목록. 온라인/FCM/Web Push 도달 가능 기기를 고른다. */
    public JSONArray callTargets(String conversationId) throws IOException {
        try {
            return request(
                "GET",
                "/api/call/targets?conversationId=" + conversationId,
                null
            ).getJSONArray("targets");
        } catch (JSONException error) {
            throw new IOException("Invalid call targets response", error);
        }
    }

    /** 상대와의 1:1 대화를 찾거나 만든다(발신 통화용). */
    public String findOrCreateDirectConversation(String peerUserId) throws IOException {
        try {
            JSONObject body = new JSONObject();
            body.put("peerUserId", peerUserId);
            JSONObject conversation =
                request("POST", "/api/conversations", body.toString())
                    .optJSONObject("conversation");
            if (conversation == null) throw new IOException("Conversation missing");
            String id = conversation.optString("id", "");
            if (id.isEmpty()) throw new IOException("Conversation id missing");
            return id;
        } catch (JSONException error) {
            throw new IOException("Invalid conversation request", error);
        }
    }

    /** FCM 토큰을 서버에 등록한다. FCM 이 설정되지 않은 빌드에서는 호출되지 않는다. */
    public void registerNativePushToken(String token) throws IOException {
        if (token == null || token.length() < 10) return;
        try {
            JSONObject body = new JSONObject();
            body.put("token", token);
            body.put("platform", "android");
            request("POST", "/api/push/native", body.toString());
        } catch (JSONException error) {
            throw new IOException("Invalid push token request", error);
        }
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
            if (responseBody.isEmpty()) return new JSONObject();
            return new JSONObject(responseBody);
        } catch (JSONException error) {
            throw new IOException("Invalid server response", error);
        }
    }
}

