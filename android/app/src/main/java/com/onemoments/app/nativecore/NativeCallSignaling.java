package com.onemoments.app.nativecore;

import com.onemoments.app.R;

import org.json.JSONObject;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import java.util.ArrayDeque;
import java.util.Deque;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * 네이티브 통화 WebSocket.
 *
 * 세션 쿠키(OkHttp CookieJar)로 `/ws` 에 접속하고, 서버의 call.* 프레임을 그대로 전달한다.
 * 위치 Foreground Service 가 살아 있는 동안 통화 초대를 받는 기본 경로이며,
 * 프로세스가 종료된 상태는 FCM(설정된 경우)이 보조한다.
 */
public final class NativeCallSignaling {
    public interface Listener {
        void onOpen();

        void onFrame(JSONObject frame);

        void onClosed();
    }

    private static final long MIN_RETRY_MS = 1_000L;
    private static final long MAX_RETRY_MS = 30_000L;
    private static final int MAX_QUEUED_FRAMES = 32;

    private final Context context;
    private final String socketUrl;
    private final NativeCookieJar cookieJar;
    private final OkHttpClient client;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Deque<String> queue = new ArrayDeque<>();
    private final Listener listener;

    private WebSocket socket;
    private volatile boolean open;
    private boolean stopped = true;
    private int retries;
    private final Runnable heartbeat = new Runnable() {
        @Override
        public void run() {
            synchronized (NativeCallSignaling.this) {
                if (stopped || !open) return;
                WebSocket current = socket;
                if (current != null) current.send("{\"type\":\"ping\"}");
            }
            handler.postDelayed(this, 25_000L);
        }
    };

    public NativeCallSignaling(Context context, Listener listener) {
        Context appContext = context.getApplicationContext();
        this.context = appContext;
        String baseUrl = appContext.getString(R.string.native_server_url)
            .trim()
            .replaceAll("/+$", "");
        // OkHttp WebSocket 은 http(s) URL 로 업그레이드한다. 쿠키도 https 기준으로 일치한다.
        this.socketUrl = baseUrl + "/ws";
        this.cookieJar = new NativeCookieJar(new NativeSecureStore(appContext));
        this.client = new OkHttpClient.Builder()
            .cookieJar(cookieJar)
            .retryOnConnectionFailure(true)
            .build();
        this.listener = listener;
    }

    public synchronized void connect() {
        if (!stopped) return;
        stopped = false;
        retries = 0;
        open();
    }

    public synchronized void close() {
        stopped = true;
        open = false;
        handler.removeCallbacksAndMessages(null);
        queue.clear();
        WebSocket current = socket;
        socket = null;
        if (current != null) current.close(1000, "client closed");
    }

    public synchronized boolean isOpen() {
        return open;
    }

    /** 연결 전이면 큐에 넣고, 열리면 순서대로 보낸다. */
    public synchronized void send(JSONObject frame) {
        if (frame == null) return;
        String raw = frame.toString();
        WebSocket current = socket;
        if (current != null && current.send(raw)) return;
        if (queue.size() >= MAX_QUEUED_FRAMES) queue.removeFirst();
        queue.addLast(raw);
    }

    private synchronized void open() {
        if (stopped || socket != null) return;
        Request request = new Request.Builder()
            .url(socketUrl)
            .header("Accept", "application/json")
            .build();
        socket = client.newWebSocket(request, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                synchronized (NativeCallSignaling.this) {
                    if (stopped || socket != webSocket) {
                        webSocket.close(1000, "stale");
                        return;
                    }
                    retries = 0;
                    open = true;
                    while (!queue.isEmpty()) {
                        String raw = queue.removeFirst();
                        if (!webSocket.send(raw)) {
                            queue.addFirst(raw);
                            break;
                        }
                    }
                }
                handler.removeCallbacks(heartbeat);
                handler.postDelayed(heartbeat, 25_000L);
                if (listener != null) listener.onOpen();
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                if (listener == null) return;
                try {
                    listener.onFrame(new JSONObject(text));
                } catch (Exception ignored) {
                    // 잘못된 프레임은 무시한다.
                }
            }

            @Override
            public void onClosing(WebSocket webSocket, int code, String reason) {
                webSocket.close(1000, null);
            }

            @Override
            public void onClosed(WebSocket webSocket, int code, String reason) {
                synchronized (NativeCallSignaling.this) {
                    if (socket == webSocket) socket = null;
                    open = false;
                }
                if (listener != null) listener.onClosed();
                scheduleReconnect();
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable error, Response response) {
                synchronized (NativeCallSignaling.this) {
                    if (socket == webSocket) socket = null;
                    open = false;
                }
                if (listener != null) listener.onClosed();
                scheduleReconnect();
            }
        });
    }

    private synchronized void scheduleReconnect() {
        if (stopped) return;
        long delay = Math.min(MAX_RETRY_MS, MIN_RETRY_MS << Math.min(retries, 5));
        retries += 1;
        handler.postDelayed(() -> {
            synchronized (NativeCallSignaling.this) {
                if (stopped || socket != null) return;
            }
            open();
        }, delay);
    }
}

