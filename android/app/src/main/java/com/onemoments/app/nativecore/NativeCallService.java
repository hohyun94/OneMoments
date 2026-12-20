package com.onemoments.app.nativecore;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.ServiceCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 네이티브 음성 통화 서비스.
 *
 * 수신 알림의 "받기"를 누르면 시작해 WebSocket 으로 call.accept 를 보내고,
 * 상대 웹 클라이언트의 offer 에 answer/ICE 를 주고받는다. 오디오는 WebRTC 가 담당한다.
 * "거절/종료"는 foreground 없이 짧게 실행해 서버에 상태만 알린다.
 */
public final class NativeCallService extends Service {
    public static final String ACTION_ACCEPT = "com.onemoments.app.call.ACCEPT";
    public static final String ACTION_CALL = "com.onemoments.app.call.CALL";
    public static final String ACTION_DECLINE = "com.onemoments.app.call.DECLINE";
    public static final String ACTION_END = "com.onemoments.app.call.END";
    public static final String ACTION_MUTE = "com.onemoments.app.call.MUTE";
    public static final String ACTION_SPEAKER = "com.onemoments.app.call.SPEAKER";

    public static final String EXTRA_CONVERSATION_ID = "conversationId";
    public static final String EXTRA_CALL_ID = "callId";
    public static final String EXTRA_MEDIA = "media";
    public static final String EXTRA_FROM_DEVICE_ID = "fromDeviceId";
    public static final String EXTRA_PEER_USERNAME = "peerUsername";
    public static final String EXTRA_CALLER_NAME = "callerName";
    public static final String EXTRA_ACTIVE = "activeCall";
    public static final String ACTION_FINISHED = "com.onemoments.app.call.FINISHED";

    private static final long CONNECT_TIMEOUT_MS = 25_000L;
    private static volatile String activeCallId;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<Ice> pendingCandidates = new ArrayList<>();

    private NativeCallSignaling signaling;
    private NativeWebRtcEngine webrtc;
    private PowerManager.WakeLock wakeLock;
    private PowerManager.WakeLock proximityWakeLock;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;

    private String conversationId;
    private String callId;
    private String fromDeviceId;
    private String media = "audio";
    private String selfUserId;
    private String peerUsername;
    private String callerName;
    private String targetDeviceId;
    private String pendingOffer;
    private String oneShotType;
    private String oneShotReason;

    private volatile boolean accepted;
    private volatile boolean webrtcReady;
    private volatile boolean acceptSent;
    private volatile boolean ending;
    private volatile boolean muted;
    private volatile boolean speaker;
    private volatile boolean outgoing;
    private volatile boolean remoteAccepted;
    private volatile boolean inviteSent;
    private volatile boolean offerCreated;
    private String pendingAnswer;
    private long connectedAt;

    public static boolean isActive(String callId) {
        return callId != null && callId.equals(activeCallId);
    }

    public static boolean hasActive() {
        return activeCallId != null;
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (action == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_ACCEPT.equals(action)) {
            acceptCall(intent);
        } else if (ACTION_CALL.equals(action)) {
            startOutgoingCall(intent);
        } else if (ACTION_DECLINE.equals(action)) {
            declineCall(intent);
        } else if (ACTION_END.equals(action)) {
            endCall(intent);
        } else if (ACTION_MUTE.equals(action)) {
            toggleMute();
        } else if (ACTION_SPEAKER.equals(action)) {
            toggleSpeaker();
        } else {
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private void acceptCall(Intent intent) {
        String nextConversation = intent.getStringExtra(EXTRA_CONVERSATION_ID);
        String nextCall = intent.getStringExtra(EXTRA_CALL_ID);
        if (nextConversation == null || nextCall == null || nextCall.isEmpty()) {
            stopSelf();
            return;
        }
        if (nextCall.equals(activeCallId) && accepted) return;
        conversationId = nextConversation;
        callId = nextCall;
        fromDeviceId = intent.getStringExtra(EXTRA_FROM_DEVICE_ID);
        callerName = intent.getStringExtra(EXTRA_CALLER_NAME);
        String requestedMedia = intent.getStringExtra(EXTRA_MEDIA);
        media = "video".equals(requestedMedia) ? "video" : "audio";
        outgoing = false;
        accepted = true;
        activeCallId = callId;
        NativeCallNotifications.cancelIncoming(this, conversationId);
        if (!startCallForeground()) {
            if (callId.equals(activeCallId)) activeCallId = null;
            stopSelf();
            return;
        }
        NativeSession session = new NativeAuthClient(this).currentSession();
        selfUserId = session == null ? null : session.userId;
        if (session == null || !"audio".equals(media)) {
            declineUnsupported();
            return;
        }
        acquireAudioFocus();
        acquireWakeLock();
        signaling = new NativeCallSignaling(this, signalingListener);
        signaling.connect();
        executor.execute(this::prepareWebRtc);
        handler.postDelayed(connectTimeout, CONNECT_TIMEOUT_MS);
    }

    private void startOutgoingCall(Intent intent) {
        if (activeCallId != null || accepted) return;
        peerUsername = intent.getStringExtra(EXTRA_PEER_USERNAME);
        callerName = peerUsername;
        outgoing = true;
        accepted = true;
        media = "audio";
        callId = UUID.randomUUID().toString();
        conversationId = "outgoing";
        activeCallId = callId;
        // startForegroundService() 직후 5초 안에 startForeground 해야 한다.
        if (!startCallForeground()) {
            activeCallId = null;
            stopSelf();
            return;
        }
        NativeSession session = new NativeAuthClient(this).currentSession();
        if (session == null) {
            cleanup();
            return;
        }
        selfUserId = session.userId;
        acquireAudioFocus();
        acquireWakeLock();
        signaling = new NativeCallSignaling(this, signalingListener);
        signaling.connect();
        executor.execute(this::prepareWebRtc);
        executor.execute(this::resolveOutgoingConversation);
        handler.postDelayed(connectTimeout, 35_000L);
    }

    private void resolveOutgoingConversation() {
        if (ending) return;
        try {
            NativeSession session = new NativeAuthClient(this).currentSession();
            if (session == null) throw new IllegalStateException("Session missing");
            String peer = peerUsername;
            if (peer == null || peer.trim().isEmpty()) {
                if ("one".equalsIgnoreCase(session.username)) {
                    peer = "ssuhan";
                } else if ("ssuhan".equalsIgnoreCase(session.username)) {
                    peer = "one";
                } else if ("two".equalsIgnoreCase(session.username)) {
                    peer = "one";
                } else {
                    throw new IllegalStateException("No call peer");
                }
            }
            if (peer.equalsIgnoreCase(session.username)) {
                throw new IllegalStateException("Cannot call self");
            }
            callerName = peer;
            String peerUserId = new NativeLocationApi(this).findUserIdByUsername(peer);
            if (peerUserId == null) throw new IllegalStateException("Peer not found");
            NativeCallApi callApi = new NativeCallApi(this);
            String directConversation = callApi.findOrCreateDirectConversation(peerUserId);
            String target = null;
            try {
                target = chooseCallTarget(callApi.callTargets(directConversation));
            } catch (Exception ignored) {
                // 대상 조회가 실패해도 온라인 WebSocket 초대는 시도한다.
            }
            synchronized (this) {
                if (ending) return;
                conversationId = directConversation;
                targetDeviceId = target;
            }
            handler.post(() -> {
                if (ending) return;
                startCallForeground();
                maybeSendInvite();
            });
        } catch (Exception error) {
            handler.post(this::failOutgoing);
        }
    }

    private String chooseCallTarget(JSONArray targets) {
        if (targets == null) return null;
        for (String key : new String[] { "online", "nativePush", "webPush" }) {
            for (int index = 0; index < targets.length(); index += 1) {
                JSONObject target = targets.optJSONObject(index);
                if (target == null || !target.optBoolean(key)) continue;
                String id = target.optString("id", "");
                if (!id.isEmpty()) return id;
            }
        }
        return null;
    }

    private boolean startCallForeground() {
        try {
            Notification notification = NativeCallNotifications.buildOngoing(
                this,
                conversationId,
                callId,
                callerName,
                muted,
                speaker,
                connectedAt
            );
            int type = 0;
            if (Build.VERSION.SDK_INT >= 30) {
                type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            }
            if (type == 0) {
                startForeground(NativeCallNotifications.ONGOING_ID, notification);
            } else {
                ServiceCompat.startForeground(
                    this,
                    NativeCallNotifications.ONGOING_ID,
                    notification,
                    type
                );
            }
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    private void declineCall(Intent intent) {
        conversationId = intent.getStringExtra(EXTRA_CONVERSATION_ID);
        callId = intent.getStringExtra(EXTRA_CALL_ID);
        fromDeviceId = intent.getStringExtra(EXTRA_FROM_DEVICE_ID);
        NativeCallNotifications.cancelIncoming(this, conversationId);
        if (callId == null || callId.isEmpty()) {
            stopSelf();
            return;
        }
        oneShotType = "call.decline";
        oneShotReason = "declined";
        if (signaling == null) {
            signaling = new NativeCallSignaling(this, oneShotListener);
            signaling.connect();
        } else if (signaling.isOpen()) {
            sendCallFrame(oneShotType, oneShotReason);
            handler.postDelayed(this::cleanup, 400);
            return;
        }
        handler.postDelayed(this::cleanup, 5_000);
    }

    private void endCall(Intent intent) {
        String requestedConversation = intent.getStringExtra(EXTRA_CONVERSATION_ID);
        String requestedCall = intent.getStringExtra(EXTRA_CALL_ID);
        if (accepted && callId != null && !callId.equals(requestedCall)) return;
        if (conversationId == null) conversationId = requestedConversation;
        if (callId == null) callId = requestedCall;
        oneShotType = outgoing && !remoteAccepted ? "call.cancel" : "call.end";
        oneShotReason = "call.end".equals(oneShotType) ? "hangup" : null;
        if (signaling == null && conversationId != null && callId != null) {
            signaling = new NativeCallSignaling(this, oneShotListener);
            signaling.connect();
            NativeCallNotifications.cancelAll(this, conversationId);
            handler.postDelayed(this::cleanup, 5_000);
            return;
        }
        if (conversationId != null && callId != null) {
            sendCallFrame(oneShotType, oneShotReason);
        }
        NativeCallNotifications.cancelAll(this, conversationId);
        handler.postDelayed(this::cleanup, 500);
    }

    private void toggleMute() {
        if (!accepted || ending) return;
        muted = !muted;
        if (webrtc != null) webrtc.setMuted(muted);
        updateOngoingNotification();
    }

    private void toggleSpeaker() {
        if (!accepted || ending) return;
        speaker = !speaker;
        if (webrtc != null) webrtc.setSpeaker(speaker);
        updateOngoingNotification();
    }


    private void prepareWebRtc() {
        if (ending) return;
        try {
            NativeCallApi api = new NativeCallApi(this);
            NativeCallApi.CallConfig config = api.callConfig();
            if (!config.enabled) {
                declineUnsupported();
                return;
            }
            NativeWebRtcEngine engine = new NativeWebRtcEngine(this, webrtcListener);
            if (!engine.start(config.iceServers)) {
                declineUnsupported();
                return;
            }
            synchronized (this) {
                if (ending) {
                    engine.close();
                    return;
                }
                webrtc = engine;
                webrtcReady = true;
            }
            handler.post(() -> {
                if (outgoing) {
                    maybeSendInvite();
                    maybeCreateOffer();
                    if (pendingAnswer != null && webrtc != null) {
                        String answer = pendingAnswer;
                        pendingAnswer = null;
                        webrtc.handleAnswer(answer);
                    }
                    synchronized (this) {
                        for (Ice candidate : pendingCandidates) {
                            if (webrtc != null) {
                                webrtc.handleCandidate(
                                    candidate.value,
                                    candidate.sdpMid,
                                    candidate.index
                                );
                            }
                        }
                        pendingCandidates.clear();
                    }
                } else {
                    maybeSendAccept();
                }
            });
        } catch (Exception error) {
            failCall();
        }
    }

    private final NativeCallSignaling.Listener oneShotListener =
        new NativeCallSignaling.Listener() {
            @Override
            public void onOpen() {
                if (ending || oneShotType == null) return;
                sendCallFrame(oneShotType, oneShotReason);
                handler.postDelayed(NativeCallService.this::cleanup, 400);
            }

            @Override
            public void onFrame(JSONObject frame) {}

            @Override
            public void onClosed() {}
        };

    private final NativeCallSignaling.Listener signalingListener =
        new NativeCallSignaling.Listener() {
            @Override
            public void onOpen() {
                maybeSendAccept();
                maybeSendInvite();
            }

            @Override
            public void onFrame(JSONObject frame) {
                handleFrame(frame);
            }

            @Override
            public void onClosed() {
                // NativeCallSignaling 이 자동으로 재연결한다.
            }
        };


    private void handleFrame(JSONObject frame) {
        if (ending || callId == null) return;
        String type = frame.optString("type");
        if (!type.startsWith("call.")) return;
        String incomingCall = frame.optString("callId");
        if (!callId.equals(incomingCall)) return;
        String fromUser = frame.optString("fromUserId");
        if (selfUserId != null && selfUserId.equals(fromUser)) return;
        String frameDevice = frame.optString("fromDeviceId", null);
        if (fromDeviceId == null) fromDeviceId = frameDevice;

        if (outgoing && "call.accepted".equals(type)) {
            remoteAccepted = true;
            handler.removeCallbacks(inviteRunnable);
            handler.removeCallbacks(connectTimeout);
            handler.postDelayed(connectTimeout, CONNECT_TIMEOUT_MS);
            maybeCreateOffer();
            return;
        }

        if (!outgoing) {
            String fromUsername = frame.optString("fromUsername", null);
            if (fromUsername != null && !fromUsername.trim().isEmpty()) {
                callerName = fromUsername.trim();
            }
        }

        if ("call.signal".equals(type)) {
            JSONObject signal = frame.optJSONObject("signal");
            if (signal == null) return;
            JSONObject description = signal.optJSONObject("description");
            if (description != null) {
                String descriptionType = description.optString("type");
                String sdp = description.optString("sdp", "");
                if (!sdp.isEmpty() && outgoing && "answer".equals(descriptionType)) {
                    synchronized (this) {
                        if (webrtcReady && webrtc != null) {
                            webrtc.handleAnswer(sdp);
                        } else {
                            pendingAnswer = sdp;
                        }
                    }
                } else if (!sdp.isEmpty() && !outgoing && "offer".equals(descriptionType)) {
                    synchronized (this) {
                        if (!acceptSent || !webrtcReady || webrtc == null) {
                            pendingOffer = sdp;
                        } else {
                            webrtc.handleOffer(sdp);
                        }
                    }
                }
            }
            JSONObject candidate = signal.optJSONObject("candidate");
            if (candidate != null) {
                String value = candidate.optString("candidate", "");
                if (value.isEmpty()) return;
                String sdpMid = candidate.optString("sdpMid", null);
                int index = candidate.optInt("sdpMLineIndex", 0);
                synchronized (this) {
                    if (webrtc != null) {
                        webrtc.handleCandidate(value, sdpMid, index);
                    } else {
                        pendingCandidates.add(new Ice(value, sdpMid, index));
                    }
                }
            }
            return;
        }

        if ("call.ended".equals(type)
            || "call.cancelled".equals(type)
            || "call.declined".equals(type)) {
            cleanup();
        }
    }

    private synchronized void maybeSendAccept() {
        if (outgoing || !accepted || acceptSent || !webrtcReady || signaling == null || ending) {
            return;
        }
        if (!signaling.isOpen()) return;
        sendCallFrame("call.accept", null);
        acceptSent = true;
        if (pendingOffer != null) {
            String offer = pendingOffer;
            pendingOffer = null;
            if (webrtc != null) webrtc.handleOffer(offer);
        }
        for (Ice candidate : pendingCandidates) {
            if (webrtc != null) {
                webrtc.handleCandidate(candidate.value, candidate.sdpMid, candidate.index);
            }
        }
        pendingCandidates.clear();
    }

    private synchronized void maybeSendInvite() {
        if (!outgoing || remoteAccepted || ending || !webrtcReady) return;
        if (signaling == null || !signaling.isOpen()) return;
        if (conversationId == null || "outgoing".equals(conversationId)) return;
        if (inviteSent) {
            handler.removeCallbacks(inviteRunnable);
            handler.postDelayed(inviteRunnable, 5_000L);
            return;
        }
        sendCallFrame("call.invite", null);
        inviteSent = true;
        handler.removeCallbacks(inviteRunnable);
        handler.postDelayed(inviteRunnable, 5_000L);
    }

    private final Runnable inviteRunnable = new Runnable() {
        @Override
        public void run() {
            if (ending || !outgoing || remoteAccepted) return;
            if (signaling != null && signaling.isOpen()
                && conversationId != null
                && !"outgoing".equals(conversationId)) {
                sendCallFrame("call.invite", null);
            }
            handler.postDelayed(this, 5_000L);
        }
    };

    private synchronized void maybeCreateOffer() {
        if (!outgoing || !remoteAccepted || !webrtcReady || webrtc == null) return;
        if (offerCreated || ending) return;
        offerCreated = true;
        webrtc.createOffer();
    }

    private void failOutgoing() {
        if (ending) return;
        cleanup();
    }

    private void sendCallFrame(String type, String reason) {
        NativeCallSignaling current = signaling;
        if (current == null || conversationId == null || callId == null) return;
        try {
            JSONObject frame = new JSONObject();
            frame.put("type", type);
            frame.put("conversationId", conversationId);
            frame.put("callId", callId);
            String destination =
                "call.invite".equals(type)
                    || ("call.cancel".equals(type) && !remoteAccepted)
                    ? targetDeviceId
                    : fromDeviceId;
            if (destination != null && !destination.isEmpty()) {
                frame.put("toDeviceId", destination);
            }
            if ("call.accept".equals(type) || "call.invite".equals(type)) {
                frame.put("media", "audio");
            }
            if (reason != null) frame.put("reason", reason);
            current.send(frame);
        } catch (Exception ignored) {
            // 프레임 생성 실패는 통화를 막지 않는다.
        }
    }


    private final NativeWebRtcEngine.Listener webrtcListener =
        new NativeWebRtcEngine.Listener() {
            @Override
            public void onAnswer(String sdp) {
                try {
                    JSONObject signal = new JSONObject();
                    JSONObject description = new JSONObject();
                    description.put("type", "answer");
                    description.put("sdp", sdp);
                    signal.put("description", description);
                    sendSignal(signal);
                } catch (Exception ignored) {
                    // SDP 인코딩 실패 시 연결이 실패로 정리된다.
                }
            }

            @Override
            public void onOffer(String sdp) {
                try {
                    JSONObject signal = new JSONObject();
                    JSONObject description = new JSONObject();
                    description.put("type", "offer");
                    description.put("sdp", sdp);
                    signal.put("description", description);
                    sendSignal(signal);
                } catch (Exception ignored) {
                    // SDP 인코딩 실패 시 연결이 실패로 정리된다.
                }
            }

            @Override
            public void onIceCandidate(String candidate, String sdpMid, int sdpMLineIndex) {
                if (candidate == null || candidate.isEmpty()) return;
                try {
                    JSONObject signal = new JSONObject();
                    JSONObject value = new JSONObject();
                    value.put("candidate", candidate);
                    value.put("sdpMid", sdpMid);
                    value.put("sdpMLineIndex", sdpMLineIndex);
                    signal.put("candidate", value);
                    sendSignal(signal);
                } catch (Exception ignored) {
                    // 후보 하나를 놓쳐도 다른 후보로 연결될 수 있다.
                }
            }

            @Override
            public void onConnected() {
                if (ending) return;
                handler.post(() -> {
                    if (ending) return;
                    connectedAt = System.currentTimeMillis();
                    handler.removeCallbacks(connectTimeout);
                    acquireProximityLock();
                    updateOngoingNotification();
                });
            }

            @Override
            public void onDisconnected() {
                // 잠시 끊김은 ICE 가 복구할 수 있으므로 즉시 종료하지 않는다.
            }

            @Override
            public void onFailed() {
                if (ending) return;
                sendCallFrame("call.end", "failed");
                handler.postDelayed(NativeCallService.this::cleanup, 300);
            }
        };

    private final Runnable connectTimeout = () -> {
        if (ending) return;
        if (webrtc != null && webrtc.isConnected()) return;
        if (outgoing && !remoteAccepted) {
            sendCallFrame("call.cancel", null);
        } else {
            sendCallFrame("call.end", "timeout");
        }
        handler.postDelayed(this::cleanup, 300);
    };


    private void sendSignal(JSONObject signal) {
        NativeCallSignaling current = signaling;
        if (current == null || conversationId == null || callId == null) return;
        try {
            JSONObject frame = new JSONObject();
            frame.put("type", "call.signal");
            frame.put("conversationId", conversationId);
            frame.put("callId", callId);
            if (fromDeviceId != null && !fromDeviceId.isEmpty()) {
                frame.put("toDeviceId", fromDeviceId);
            }
            frame.put("signal", signal);
            current.send(frame);
        } catch (Exception ignored) {
            // 시그널 하나를 놓쳐도 연결 상태 콜백이 정리한다.
        }
    }

    private void updateOngoingNotification() {
        if (!accepted || ending) return;
        // FGS 알림은 태그가 없는 단일 알림이어야 하므로 startForeground 로 갱신한다.
        startCallForeground();
    }

    private void declineUnsupported() {
        sendCallFrame("call.decline", "unsupported");
        NativeCallNotifications.cancelAll(this, conversationId);
        handler.postDelayed(this::cleanup, 800);
    }

    private void failCall() {
        sendCallFrame("call.end", "failed");
        handler.postDelayed(this::cleanup, 300);
    }

    private void cleanup() {
        if (ending) return;
        ending = true;
        handler.removeCallbacksAndMessages(null);
        NativeCallSignaling currentSignaling = signaling;
        signaling = null;
        if (currentSignaling != null) currentSignaling.close();
        NativeWebRtcEngine currentWebrtc = webrtc;
        webrtc = null;
        if (currentWebrtc != null) currentWebrtc.close();
        NativeCallNotifications.cancelAll(this, conversationId);
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (RuntimeException ignored) {
            // 이미 서비스가 내려간 경우.
        }
        releaseProximityLock();
        releaseWakeLock();
        releaseAudioFocus();
        if (callId != null && callId.equals(activeCallId)) activeCallId = null;
        try {
            sendBroadcast(
                new Intent(ACTION_FINISHED).setPackage(getPackageName())
            );
        } catch (RuntimeException ignored) {
            // 브로드캐스트 제한은 화면 정리에만 영향을 준다.
        }
        stopSelf();
    }

    private void acquireAudioFocus() {
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audioManager == null) return;
        audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
        audioManager.setSpeakerphoneOn(false);
        if (Build.VERSION.SDK_INT >= 26) {
            AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attributes)
                .build();
            audioManager.requestAudioFocus(focusRequest);
        }
    }

    private void releaseAudioFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= 26 && focusRequest != null) {
            audioManager.abandonAudioFocusRequest(focusRequest);
        }
        audioManager.setSpeakerphoneOn(false);
        audioManager.setMode(AudioManager.MODE_NORMAL);
        focusRequest = null;
        audioManager = null;
    }

    private void acquireWakeLock() {
        PowerManager manager = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (manager == null) return;
        try {
            wakeLock = manager.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "onemoments:voice-call"
            );
            wakeLock.acquire(10 * 60 * 1000L);
        } catch (RuntimeException ignored) {
            wakeLock = null;
        }
    }

    private void acquireProximityLock() {
        PowerManager manager = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (manager == null || proximityWakeLock != null) return;
        try {
            proximityWakeLock = manager.newWakeLock(
                PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK,
                "onemoments:voice-call-proximity"
            );
            proximityWakeLock.acquire();
        } catch (RuntimeException ignored) {
            proximityWakeLock = null;
        }
    }

    private void releaseProximityLock() {
        PowerManager.WakeLock current = proximityWakeLock;
        proximityWakeLock = null;
        if (current != null && current.isHeld()) current.release();
    }

    private void releaseWakeLock() {
        PowerManager.WakeLock current = wakeLock;
        wakeLock = null;
        if (current != null && current.isHeld()) current.release();
    }

    @Override
    public void onDestroy() {
        cleanup();
        executor.shutdownNow();
        super.onDestroy();
    }

    private static final class Ice {
        final String value;
        final String sdpMid;
        final int index;

        Ice(String value, String sdpMid, int index) {
            this.value = value;
            this.sdpMid = sdpMid;
            this.index = index;
        }
    }
}

