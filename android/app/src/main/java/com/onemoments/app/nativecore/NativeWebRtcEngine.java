package com.onemoments.app.nativecore;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioManager;

import androidx.core.content.ContextCompat;

import org.webrtc.AudioSource;
import org.webrtc.AudioTrack;
import org.webrtc.DataChannel;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpTransceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * 네이티브 WebRTC 음성 통화(수신 전용).
 *
 * 웹 클라이언트가 만든 offer 를 받아 answer 를 만들고, ICE 는 서버 WS 로 중계한다.
 * 오디오 재생은 WebRTC 의 기본 AudioDeviceModule 이 담당한다.
 */
public final class NativeWebRtcEngine {
    public interface Listener {
        void onAnswer(String sdp);

        void onOffer(String sdp);

        void onIceCandidate(String candidate, String sdpMid, int sdpMLineIndex);

        void onConnected();

        void onDisconnected();

        void onFailed();
    }

    private static boolean factoryInitialized;

    private final Context context;
    private final Listener listener;
    private final List<IceCandidate> pendingCandidates = new ArrayList<>();

    private PeerConnectionFactory factory;
    private PeerConnection peerConnection;
    private AudioSource audioSource;
    private AudioTrack audioTrack;
    private AudioManager audioManager;
    private boolean remoteDescriptionSet;
    private boolean closed;
    private boolean connected;

    public NativeWebRtcEngine(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
    }

    /** 마이크 권한을 확인하고 PeerConnection/로컬 오디오 트랙을 준비한다. */
    public synchronized boolean start(List<NativeCallApi.IceServer> iceServers) {
        if (closed || peerConnection != null) return false;
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        if (!factoryInitialized) {
            PeerConnectionFactory.initialize(
                PeerConnectionFactory.InitializationOptions.builder(context)
                    .setEnableInternalTracer(false)
                    .createInitializationOptions()
            );
            factoryInitialized = true;
        }
        factory = PeerConnectionFactory.builder()
            .setOptions(new PeerConnectionFactory.Options())
            .createPeerConnectionFactory();
        audioManager = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audioManager != null) {
            audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
            audioManager.setSpeakerphoneOn(false);
        }
        MediaConstraints constraints = new MediaConstraints();
        audioSource = factory.createAudioSource(constraints);
        audioTrack = factory.createAudioTrack("onemoments-audio", audioSource);
        if (audioTrack == null) {
            close();
            return false;
        }
        List<PeerConnection.IceServer> servers = new ArrayList<>();
        if (iceServers != null) {
            for (NativeCallApi.IceServer server : iceServers) {
                if (server == null || server.urls == null || server.urls.isEmpty()) continue;
                PeerConnection.IceServer.Builder builder =
                    PeerConnection.IceServer.builder(server.urls);
                if (server.username != null && !server.username.isEmpty()) {
                    builder.setUsername(server.username);
                }
                if (server.credential != null && !server.credential.isEmpty()) {
                    builder.setPassword(server.credential);
                }
                servers.add(builder.createIceServer());
            }
        }
        PeerConnection.RTCConfiguration config =
            new PeerConnection.RTCConfiguration(servers);
        config.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
        config.bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE;
        config.rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE;
        config.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;
        peerConnection = factory.createPeerConnection(config, observer);
        if (peerConnection == null) {
            close();
            return false;
        }
        return true;
    }

    public synchronized boolean isReady() {
        return !closed && peerConnection != null;
    }

    public synchronized boolean isConnected() {
        return connected;
    }

    /** 웹 클라이언트의 offer 를 적용하고 answer 를 만든다. */
    public synchronized void handleOffer(String sdp) {
        PeerConnection pc = peerConnection;
        if (closed || pc == null || sdp == null || sdp.isEmpty()) return;
        pc.setRemoteDescription(new SdpAdapter() {
            @Override
            public void onSetSuccess() {
                attachAudioAndAnswer();
            }

            @Override
            public void onSetFailure(String error) {
                if (!closed) listener.onFailed();
                close();
            }
        }, new SessionDescription(SessionDescription.Type.OFFER, sdp));
    }

    /** 발신 통화: 오디오 트랜시버를 만들고 offer 를 생성한다. */
    public synchronized void createOffer() {
        PeerConnection pc = peerConnection;
        if (closed || pc == null || audioTrack == null) return;
        RtpTransceiver.RtpTransceiverInit init =
            new RtpTransceiver.RtpTransceiverInit(
                RtpTransceiver.RtpTransceiverDirection.SEND_RECV,
                Collections.singletonList("onemoments-audio")
            );
        pc.addTransceiver(audioTrack, init);
        pc.createOffer(new SdpAdapter() {
            @Override
            public void onCreateSuccess(SessionDescription offer) {
                PeerConnection current = peerConnection;
                if (closed || current == null || offer == null) return;
                current.setLocalDescription(new SdpAdapter() {
                    @Override
                    public void onSetSuccess() {
                        if (!closed && offer.description != null) {
                            listener.onOffer(offer.description);
                        }
                    }

                    @Override
                    public void onSetFailure(String error) {
                        if (!closed) listener.onFailed();
                        close();
                    }
                }, offer);
            }

            @Override
            public void onCreateFailure(String error) {
                if (!closed) listener.onFailed();
                close();
            }
        }, new MediaConstraints());
    }

    /** 발신 통화: 상대 answer 를 적용한다. */
    public synchronized void handleAnswer(String sdp) {
        PeerConnection pc = peerConnection;
        if (closed || pc == null || sdp == null || sdp.isEmpty()) return;
        pc.setRemoteDescription(new SdpAdapter() {
            @Override
            public void onSetSuccess() {
                remoteDescriptionSet = true;
                PeerConnection current = peerConnection;
                if (closed || current == null) return;
                for (IceCandidate candidate : pendingCandidates) {
                    current.addIceCandidate(candidate);
                }
                pendingCandidates.clear();
            }

            @Override
            public void onSetFailure(String error) {
                if (!closed) listener.onFailed();
                close();
            }
        }, new SessionDescription(SessionDescription.Type.ANSWER, sdp));
    }

    public synchronized void handleCandidate(String candidate, String sdpMid, int sdpMLineIndex) {
        if (closed || candidate == null || candidate.isEmpty()) return;
        IceCandidate ice = new IceCandidate(sdpMid, sdpMLineIndex, candidate);
        PeerConnection pc = peerConnection;
        if (pc == null || !remoteDescriptionSet) {
            pendingCandidates.add(ice);
            return;
        }
        pc.addIceCandidate(ice);
    }

    public synchronized void setMuted(boolean muted) {
        if (audioTrack != null) audioTrack.setEnabled(!muted);
    }

    public synchronized void setSpeaker(boolean speaker) {
        if (audioManager != null) audioManager.setSpeakerphoneOn(speaker);
    }

    /** 마이크를 끄고 PeerConnection/오디오 세션을 정리한다. */
    public synchronized void close() {
        if (closed) return;
        closed = true;
        connected = false;
        remoteDescriptionSet = false;
        pendingCandidates.clear();
        PeerConnection pc = peerConnection;
        peerConnection = null;
        if (pc != null) {
            try {
                pc.close();
            } catch (Exception ignored) {
                // 이미 닫힌 경우.
            }
            pc.dispose();
        }
        if (audioTrack != null) {
            audioTrack.dispose();
            audioTrack = null;
        }
        if (audioSource != null) {
            audioSource.dispose();
            audioSource = null;
        }
        if (factory != null) {
            factory.dispose();
            factory = null;
        }
        if (audioManager != null) {
            audioManager.setSpeakerphoneOn(false);
            audioManager.setMode(AudioManager.MODE_NORMAL);
            audioManager = null;
        }
    }

    private synchronized void attachAudioAndAnswer() {
        if (closed) return;
        PeerConnection pc = peerConnection;
        if (pc == null) return;
        remoteDescriptionSet = true;
        boolean attached = false;
        for (RtpTransceiver transceiver : pc.getTransceivers()) {
            if (transceiver.getMediaType() != MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO) {
                continue;
            }
            transceiver.setDirection(RtpTransceiver.RtpTransceiverDirection.SEND_RECV);
            transceiver.getSender().setTrack(audioTrack, true);
            attached = true;
        }
        if (!attached && audioTrack != null) {
            pc.addTrack(audioTrack, Collections.singletonList("onemoments-audio"));
        }
        for (IceCandidate candidate : pendingCandidates) {
            pc.addIceCandidate(candidate);
        }
        pendingCandidates.clear();
        pc.createAnswer(new SdpAdapter() {
            @Override
            public void onCreateSuccess(SessionDescription answer) {
                PeerConnection current = peerConnection;
                if (closed || current == null || answer == null) return;
                current.setLocalDescription(new SdpAdapter() {
                    @Override
                    public void onSetSuccess() {
                        if (!closed && answer.description != null) {
                            listener.onAnswer(answer.description);
                        }
                    }

                    @Override
                    public void onSetFailure(String error) {
                        if (!closed) listener.onFailed();
                        close();
                    }
                }, answer);
            }

            @Override
            public void onCreateFailure(String error) {
                if (!closed) listener.onFailed();
                close();
            }
        }, new MediaConstraints());
    }

    private final PeerConnection.Observer observer = new PeerConnection.Observer() {
        @Override
        public void onSignalingChange(PeerConnection.SignalingState state) {}

        @Override
        public void onIceConnectionChange(PeerConnection.IceConnectionState state) {
            if (closed) return;
            if (state == PeerConnection.IceConnectionState.FAILED) {
                listener.onFailed();
            } else if (state == PeerConnection.IceConnectionState.DISCONNECTED) {
                listener.onDisconnected();
            }
        }

        @Override
        public void onIceConnectionReceivingChange(boolean receiving) {}

        @Override
        public void onIceGatheringChange(PeerConnection.IceGatheringState state) {}

        @Override
        public void onIceCandidate(IceCandidate candidate) {
            if (closed || candidate == null) return;
            listener.onIceCandidate(candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex);
        }

        @Override
        public void onIceCandidatesRemoved(IceCandidate[] candidates) {}

        @Override
        public void onAddStream(MediaStream stream) {}

        @Override
        public void onRemoveStream(MediaStream stream) {}

        @Override
        public void onDataChannel(DataChannel dataChannel) {}

        @Override
        public void onRenegotiationNeeded() {}

        @Override
        public void onConnectionChange(PeerConnection.PeerConnectionState state) {
            if (closed) return;
            if (state == PeerConnection.PeerConnectionState.CONNECTED) {
                connected = true;
                listener.onConnected();
            } else if (state == PeerConnection.PeerConnectionState.DISCONNECTED) {
                connected = false;
                listener.onDisconnected();
            } else if (state == PeerConnection.PeerConnectionState.FAILED) {
                connected = false;
                listener.onFailed();
            }
        }
    };

    private abstract static class SdpAdapter implements SdpObserver {
        @Override
        public void onCreateSuccess(SessionDescription sdp) {}

        @Override
        public void onSetSuccess() {}

        @Override
        public void onCreateFailure(String error) {}

        @Override
        public void onSetFailure(String error) {}
    }
}


