import { useI18n } from "./i18n.tsx";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { CallOverlay } from "./components/CallOverlay.tsx";
import { api } from "./lib/api.ts";
import { useSession } from "./session.tsx";
import {
  callDeclineNote,
  callEndNote,
  canShareScreen,
  countVideoInputs,
  nextCameraFacing,
  normalizeIceServers,
  videoConstraints,
  videoTransceiverRole,
  type CameraFacing,
} from "./lib/call.ts";
import {
  acquireCallAudio,
  applyCallAudioSession,
  nativeCallAudioAvailable,
  resetCallAudioSession,
  resetNativeCallAudio,
  setNativeSpeakerphone,
  speakerphoneForMedia,
} from "./lib/callAudio.ts";
import { useRealtime } from "./realtime.tsx";
import { startRingtone, stopVibration, vibrateIncomingCall } from "./lib/callRing.ts";
import { closeCallNotification, showIncomingCallNotification } from "./lib/push.ts";
import type {
  CallConfig,
  CallServerFrame,
  CallSignal,
  ConversationSummary,
  ServerFrame,
} from "./types.ts";

export type CallPhase = "idle" | "outgoing" | "incoming" | "connecting" | "active" | "ended";

export interface CallSession {
  callId: string;
  conversationId: string;
  peerUserId: string;
  peerLabel: string;
  /** 상대 기기 ID. 수락 후 SDP/ICE 시그널링을 그 기기로만 보낸다(없으면 상대 전 기기). */
  peerDeviceId: string | null;
  direction: "outgoing" | "incoming";
  phase: CallPhase;
  media: "audio" | "video";
  muted: boolean;
  /** 영상 통화에서 카메라를 껐는지 */
  cameraOff: boolean;
  /** 화면 공유 중인지(내 화면을 상대에게 보내는 중) */
  screenSharing: boolean;
  /** 상대가 화면을 공유 중인지(시그널링으로만 알린다) */
  remoteScreenSharing: boolean;
  /** 현재 카메라 방향(모바일 전면/후면) */
  facing: CameraFacing;
  /** 비디오 입력 장치가 2개 이상이면 카메라 전환 버튼을 노출한다. */
  canFlipCamera: boolean;
  /** 연결 완료 시각(ms). 통화 시간 표시에 쓴다. */
  connectedAt: number | null;
  /** 종료/거절 안내 문구. */
  note: string | null;
}

interface CallContextValue {
  enabled: boolean;
  videoEnabled: boolean;
  session: CallSession | null;
  startCall: (input: {
    conversationId: string;
    peerUserId: string;
    peerLabel: string;
    media?: "audio" | "video";
    /** 벨을 울릴 상대 기기(온라인 세션). 지정하면 그 기기에만 벨이 울린다. */
    targetDeviceId?: string;
  }) => Promise<void>;
  accept: () => Promise<void>;
  decline: () => void;
  hangup: () => void;
  toggleMute: () => void;
  toggleCamera: () => void;
  /** 화면 공유 시작/중지(영상 통화 연결 후). */
  toggleScreenShare: () => Promise<void>;
  /** 전면/후면 카메라 전환(장치가 2개 이상일 때). */
  flipCamera: () => Promise<void>;
  /** 네이티브 음성 통화에서 스피커 사용 여부(기본 수화부). */
  speakerOn: boolean;
  /** 수화부/스피커 토글 노출 여부(안드로이드 래퍼). */
  speakerToggleAvailable: boolean;
  /** 네이티브 음성 통화의 스피커/수화부 전환. */
  toggleSpeaker: () => void;
  /** 원격/로컬 영상 표시용 엘리먼트 참조(영상 통화에서만 사용). */
  remoteVideoRef: RefObject<HTMLVideoElement | null>;
  /** 상대가 화면을 공유할 때 작은 타일로 보여줄 상대 카메라. */
  remoteCameraRef: RefObject<HTMLVideoElement | null>;
  localVideoRef: RefObject<HTMLVideoElement | null>;
  /** 내 화면 공유 썸네일. */
  localScreenRef: RefObject<HTMLVideoElement | null>;
  /** 영상 엘리먼트가 늦게 마운트되어도 붙일 수 있도록 스트림도 노출한다. */
  remoteVideoStream: MediaStream | null;
  remoteScreenStream: MediaStream | null;
  localVideoStream: MediaStream | null;
  localScreenStream: MediaStream | null;
}

const CallContext = createContext<CallContextValue | null>(null);

const ENDED_VISIBLE_MS = 4_000;

/** 벨이 울리는 동안 같은 callId 로 초대를 반복하는 간격(수신 기기가 늦게 열려도 받을 수 있게). */
const INVITE_REPEAT_MS = 5_000;
/** 연결(ICE)이 붙기까지 기다리는 최대 시간. */
const CONNECT_TIMEOUT_MS = 15_000;

/**
 * 1:1 음성 통화 상태와 WebRTC 연결을 관리한다.
 *
 * 서버는 시그널링만 중계하며(저장 없음), 오디오는 브라우저 간 P2P 또는 TURN 으로 흐른다.
 * 통화 상태는 메모리에서만 유지되므로 새로고침하면 통화가 종료된다(docs/29-voice-call.md).
 */
export function CallProvider({ children }: { children: ReactNode }) {
  const { t, locale } = useI18n();
  const { sendFrame, subscribeFrames } = useRealtime();
  const queryClient = useQueryClient();
  const { session: account } = useSession();
  /** 내 계정 ID. 내 다른 기기가 보낸 시그널링을 무시하는 데 쓴다. */
  const selfUserIdRef = useRef<string | null>(null);
  selfUserIdRef.current = account?.user.id ?? null;

  const [config, setConfig] = useState<CallConfig | null>(null);
  const [session, setSession] = useState<CallSession | null>(null);

  const sessionRef = useRef<CallSession | null>(null);
  sessionRef.current = session;
  const configRef = useRef<CallConfig | null>(null);
  configRef.current = config;

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  /** 발신 영상 통화에서 수락 전에 먼저 켜 두는 카메라 전용 스트림(마이크 없음). */
  const previewStreamRef = useRef<MediaStream | null>(null);
  /** 화면 공유 중일 때의 디스플레이 스트림. */
  const screenStreamRef = useRef<MediaStream | null>(null);
  /** 현재 카메라 트랙(화면 공유를 끝낼 때 되돌릴 대상). */
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const facingRef = useRef<CameraFacing>("user");
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteCameraRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const localScreenRef = useRef<HTMLVideoElement | null>(null);
  /** 카메라·화면 송신자. 연결 시 만든 트랜시버에서 가져온다. */
  const cameraSenderRef = useRef<RTCRtpSender | null>(null);
  const screenSenderRef = useRef<RTCRtpSender | null>(null);
  const screenTransceiverRef = useRef<RTCRtpTransceiver | null>(null);
  const [remoteVideoStream, setRemoteVideoStream] = useState<MediaStream | null>(null);
  const [remoteScreenStream, setRemoteScreenStream] = useState<MediaStream | null>(null);
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  /** 네이티브 음성 통화의 스피커 사용 여부(기본 수화부). */
  const [speakerOn, setSpeakerOn] = useState(false);
  const speakerOnRef = useRef(false);
  const [speakerToggleAvailable] = useState(() => nativeCallAudioAvailable());
  /** 오디오 트랙이 인터럽트로 끊겼을 때 재획득하는 함수(최신 콜백 참조). */
  const recoverAudioRef = useRef<(() => void) | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const pendingOfferRef = useRef<CallSignal["description"] | null>(null);
  const ringTimerRef = useRef<number | undefined>(undefined);
  const inviteTimerRef = useRef<number | undefined>(undefined);
  const endedTimerRef = useRef<number | undefined>(undefined);
  const connectTimerRef = useRef<number | undefined>(undefined);
  const disconnectTimerRef = useRef<number | undefined>(undefined);
  const restartTimerRef = useRef<number | undefined>(undefined);
  const restartAttemptsRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    api<CallConfig>("/api/call/config")
      .then((value) => {
        if (!cancelled) {
          setConfig({ ...value, iceServers: normalizeIceServers(value.iceServers) });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const clearTimers = useCallback(() => {
    if (ringTimerRef.current) window.clearTimeout(ringTimerRef.current);
    ringTimerRef.current = undefined;
    if (inviteTimerRef.current) window.clearInterval(inviteTimerRef.current);
    inviteTimerRef.current = undefined;
    if (endedTimerRef.current) window.clearTimeout(endedTimerRef.current);
    endedTimerRef.current = undefined;
    if (connectTimerRef.current) window.clearTimeout(connectTimerRef.current);
    connectTimerRef.current = undefined;
    if (disconnectTimerRef.current) window.clearTimeout(disconnectTimerRef.current);
    disconnectTimerRef.current = undefined;
    if (restartTimerRef.current) window.clearTimeout(restartTimerRef.current);
    restartTimerRef.current = undefined;
    restartAttemptsRef.current = 0;
  }, []);

  // 수신 중 벨소리·진동(수락·거절·종료 시 정지)
  useEffect(() => {
    if (session?.phase !== "incoming") return;
    const ringtone = startRingtone();
    vibrateIncomingCall();
    const vibrationTimer = window.setInterval(() => vibrateIncomingCall(), 3_000);
    return () => {
      ringtone?.stop();
      window.clearInterval(vibrationTimer);
      stopVibration();
    };
  }, [session?.phase, session?.callId]);

  const releaseMedia = useCallback(() => {
    // 통화용 오디오 세션/라우팅을 기본 상태로 되돌린다.
    resetCallAudioSession();
    void resetNativeCallAudio();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    previewStreamRef.current?.getTracks().forEach((track) => track.stop());
    previewStreamRef.current = null;
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current = null;
    cameraTrackRef.current = null;
    facingRef.current = "user";
    cameraSenderRef.current = null;
    screenSenderRef.current = null;
    screenTransceiverRef.current = null;
    if (remoteCameraRef.current) remoteCameraRef.current.srcObject = null;
    if (localScreenRef.current) localScreenRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    setRemoteVideoStream(null);
    setRemoteScreenStream(null);
    setLocalVideoStream(null);
    setLocalScreenStream(null);
    const pc = pcRef.current;
    pcRef.current = null;
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.close();
    }
    pendingCandidatesRef.current = [];
    pendingOfferRef.current = null;
  }, []);

  const finish = useCallback(
    (note: string) => {
      clearTimers();
      releaseMedia();
      speakerOnRef.current = false;
      setSpeakerOn(false);
      // 통화 알림이 남아 있으면 정리한다.
      const conversationId = sessionRef.current?.conversationId;
      if (conversationId) void closeCallNotification(conversationId);
      // 부재중/통화 종료가 대화 목록 배지에 즉시 반영되게 한다.
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      setSession((current) => {
        if (!current) return current;
        const callId = current.callId;
        endedTimerRef.current = window.setTimeout(() => {
          setSession((value) => (value?.callId === callId ? null : value));
        }, ENDED_VISIBLE_MS);
        return { ...current, phase: "ended", note };
      });
    },
    [clearTimers, queryClient, releaseMedia],
  );

  const sendSignal = useCallback(
    (signal: CallSignal) => {
      const current = sessionRef.current;
      if (!current) return;
      sendFrame({
        type: "call.signal",
        conversationId: current.conversationId,
        callId: current.callId,
        ...(current.peerDeviceId ? { toDeviceId: current.peerDeviceId } : {}),
        signal,
      });
    },
    [sendFrame],
  );

  const flushCandidates = useCallback(async () => {
    const pc = pcRef.current;
    if (!pc?.remoteDescription) return;
    const queued = pendingCandidatesRef.current;
    pendingCandidatesRef.current = [];
    for (const candidate of queued) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
  }, []);

  /** ICE 연결이 일정 시간 안에 붙지 않으면 실패로 처리해 UI 가 멈춰 있지 않게 한다. */
  const startConnectTimeout = useCallback(
    (callId: string) => {
      if (connectTimerRef.current) window.clearTimeout(connectTimerRef.current);
      connectTimerRef.current = window.setTimeout(() => {
        const current = sessionRef.current;
        if (!current || current.callId !== callId) return;
        if (current.phase !== "connecting") return;
        sendFrame({
          type: "call.end",
          conversationId: current.conversationId,
          callId,
          ...(current.peerDeviceId ? { toDeviceId: current.peerDeviceId } : {}),
          reason: "failed",
        });
        finish(t("call.error.connectHint"));
      }, CONNECT_TIMEOUT_MS);
    },
    [finish, sendFrame],
  );

  /** 통화 중 연결이 끊겼을 때 ICE restart 로 재협상한다(발신자만 시작해 glare 를 피한다). */
  const attemptIceRestart = useCallback(
    (pc: RTCPeerConnection, callId: string) => {
      const current = sessionRef.current;
      if (!current || current.callId !== callId) return;
      if (pcRef.current !== pc) return;
      if (pc.connectionState === "connected") return;
      if (restartAttemptsRef.current >= 2) return;
      restartAttemptsRef.current += 1;
      void (async () => {
        try {
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          sendSignal({ description: { type: "offer", sdp: offer.sdp ?? "" } });
        } catch {
          // 재협상 실패는 아래 유예 타이머가 종료로 정리한다.
        }
      })();
    },
    [sendSignal],
  );

  /** 비디오 입력 장치 수를 세어 카메라 전환 버튼 노출 여부를 갱신한다. */
  const refreshCameraDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const canFlip = countVideoInputs(devices) > 1;
      setSession((value) =>
        value && value.media === "video" ? { ...value, canFlipCamera: canFlip } : value,
      );
    } catch {
      // 장치 열거 실패는 기능 저하일 뿐이라 무시한다.
    }
  }, []);

  /** 마이크 트랙이 mute/ended 되면 잠시 후 재획득을 시도한다(iOS 오디오 인터럽트 회피). */
  const monitorAudioTrack = useCallback((stream: MediaStream) => {
    const track = stream.getAudioTracks()[0];
    if (!track) return;
    const retry = () => {
      window.setTimeout(() => {
        const current = localStreamRef.current?.getAudioTracks()[0] ?? null;
        if (!current || current.readyState === "ended" || current.muted) {
          recoverAudioRef.current?.();
        }
      }, 1_000);
    };
    track.onmute = retry;
    track.onended = retry;
  }, []);

  /**
   * 통화 중 마이크가 끊기면 새 트랙을 얻어 송신 트랙을 교체한다.
   * WebKit 은 전화·시리 등 오디오 인터럽트 뒤 트랙이 살아 있어도 무음이 될 수 있다.
   */
  const recoverAudioTrack = useCallback(async () => {
    const current = sessionRef.current;
    const pc = pcRef.current;
    const local = localStreamRef.current;
    if (!current || !pc || !local) return;
    if (current.phase !== "connecting" && current.phase !== "active") return;
    if (current.muted) return;
    const existing = local.getAudioTracks()[0] ?? null;
    if (existing && existing.readyState === "live" && !existing.muted) return;
    try {
      const fresh = await acquireCallAudio();
      const track = fresh.getAudioTracks()[0];
      if (!track) {
        fresh.getTracks().forEach((item) => item.stop());
        return;
      }
      const sender =
        pc.getSenders().find((item) => item.track?.kind === "audio") ??
        pc.getTransceivers().find((tx) => tx.receiver.track?.kind === "audio")?.sender ??
        null;
      if (!sender) {
        fresh.getTracks().forEach((item) => item.stop());
        return;
      }
      await sender.replaceTrack(track);
      if (existing) {
        local.removeTrack(existing);
        existing.stop();
      }
      local.addTrack(track);
      monitorAudioTrack(local);
    } catch {
      // 재획득 실패는 일시적일 수 있어 다음 visibility/mute 이벤트에서 다시 시도한다.
    }
  }, [monitorAudioTrack]);

  // 최신 복구 콜백을 참조해 두어 mute 이벤트/가시성 핸들러가 항상 최신 상태를 쓰게 한다.
  useEffect(() => {
    recoverAudioRef.current = () => void recoverAudioTrack();
  }, [recoverAudioTrack]);

  // 화면이 다시 보이면 마이크 트랙 상태를 점검한다(iOS 오디오 인터럽트 회피).
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible") return;
      const current = sessionRef.current;
      if (!current || (current.phase !== "connecting" && current.phase !== "active")) return;
      window.setTimeout(() => recoverAudioRef.current?.(), 400);
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, []);

  /**
   * 상대 offer 로 만들어진 트랜시버에 **내 트랙을 붙인다**(수신 측).
   *
   * 미리 `addTransceiver` 로 만들어 두면 offer 의 m-line 과 연결되지 않아 answer 가 recvonly 가 된다.
   * 따라서 수신자는 offer 로 생성된 트랜시버에 `replaceTrack` 으로 트랙만 붙이고 방향을 sendrecv 로 바꾼다.
   */
  const adoptRemoteTransceivers = useCallback(async (pc: RTCPeerConnection) => {
    const stream = localStreamRef.current;
    const audioTrack = stream?.getAudioTracks()[0] ?? null;
    const cameraTrack = stream?.getVideoTracks()[0] ?? null;
    const transceivers = pc.getTransceivers();
    const audioTx = transceivers.find((tx) => tx.receiver.track?.kind === "audio") ?? null;
    const videoTxs = transceivers.filter((tx) => tx.receiver.track?.kind === "video");

    if (audioTx && audioTrack) {
      audioTx.direction = "sendrecv";
      await audioTx.sender.replaceTrack(audioTrack).catch(() => undefined);
    }
    const cameraTx = videoTxs[0] ?? null;
    if (cameraTx && cameraTrack) {
      cameraTx.direction = "sendrecv";
      await cameraTx.sender.replaceTrack(cameraTrack).catch(() => undefined);
      cameraSenderRef.current = cameraTx.sender;
    }
    const screenTx = videoTxs[1] ?? null;
    if (screenTx) {
      screenTx.direction = "sendrecv";
      screenTransceiverRef.current = screenTx;
      screenSenderRef.current = screenTx.sender;
    }
  }, []);

  const prepareConnection = useCallback(
    async (
      cfg: CallConfig,
      callId: string,
      media: "audio" | "video",
      role: "offerer" | "answerer",
      /** 수락 제스처 안에서 미리 시작한 마이크 요청(음성 통화). */
      prefetchedAudio: Promise<MediaStream> | null = null,
    ): Promise<RTCPeerConnection | null> => {
      if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
        finish(t("call.error.unsupported"));
        return null;
      }
      // 발신 미리보기로 이미 켠 카메라는 그대로 쓰고, 마이크만 추가로 얻는다.
      const previewTrack =
        media === "video"
          ? (previewStreamRef.current
              ?.getVideoTracks()
              .find((track) => track.readyState === "live") ?? null)
          : null;
      let stream: MediaStream;
      if (media === "audio" && prefetchedAudio) {
        try {
          stream = await prefetchedAudio;
        } catch {
          finish(t("call.error.micPermission"));
          return null;
        }
      } else {
        try {
          if (previewTrack) {
            const audio = await acquireCallAudio();
            stream = new MediaStream([...audio.getAudioTracks(), previewTrack]);
            previewStreamRef.current = null;
          } else {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
              ...(media === "video" ? { video: videoConstraints(facingRef.current) } : {}),
            });
          }
        } catch {
          finish(
            previewTrack
              ? t("call.error.micPermission")
              : media === "video"
                ? t("call.error.cameraMicPermission")
                : t("call.error.micPermission"),
          );
          return null;
        }
      }
      // 통화가 마이크/카메라 준비 중에 끝났다면 장치를 켜 둔 채 두지 않는다.
      const latest = sessionRef.current;
      if (!latest || latest.callId !== callId) {
        stream.getTracks().forEach((track) => track.stop());
        return null;
      }
      localStreamRef.current = stream;
      // iOS Safari 는 음성 통화에서 수화부·마이크를 함께 쓰는 세션이 필요하다.
      applyCallAudioSession(media);
      if (stream.getAudioTracks().length > 0) monitorAudioTrack(stream);
      if (speakerToggleAvailable) {
        const useSpeaker = speakerphoneForMedia(media);
        speakerOnRef.current = useSpeaker;
        setSpeakerOn(useSpeaker);
        void setNativeSpeakerphone(useSpeaker);
      }
      if (media === "video") {
        cameraTrackRef.current = stream.getVideoTracks()[0] ?? null;
        setLocalVideoStream(stream);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
          void localVideoRef.current.play().catch(() => undefined);
        }
        void refreshCameraDevices();
      }
      const pc = new RTCPeerConnection({ iceServers: cfg.iceServers });
      pcRef.current = pc;
      // 비디오는 **카메라(0), 화면(1)** 두 m-line 을 미리 협상한다.
      // 그래야 화면 공유를 시작/중지할 때 재협상(offer/answer) 없이 송신 트랙만 교체할 수 있다.
      // m-line 은 **offer 를 만드는 쪽만** 추가한다(수신 측이 미리 만들면 offer 의 m-line 과 연결되지 않는다).
      if (role === "offerer") {
        const audioTrack = stream.getAudioTracks()[0] ?? null;
        if (audioTrack) {
          pc.addTransceiver(audioTrack, { direction: "sendrecv", streams: [stream] });
        }
        if (media === "video") {
          const cameraTrack = stream.getVideoTracks()[0] ?? null;
          if (cameraTrack) {
            cameraSenderRef.current = pc.addTransceiver(cameraTrack, {
              direction: "sendrecv",
              streams: [stream],
            }).sender;
          }
          screenTransceiverRef.current = pc.addTransceiver("video", { direction: "sendrecv" });
          screenSenderRef.current = screenTransceiverRef.current.sender;
        }
      }

      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        if (sessionRef.current?.callId !== callId) return;
        sendSignal({
          candidate: {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
            usernameFragment: event.candidate.usernameFragment,
          },
        });
      };
      pc.ontrack = (event) => {
        if (event.track.kind === "video") {
          // 비디오 m-line 순서로 카메라/화면을 구분한다(양쪽이 같은 순서로 협상한다).
          const videoIndex = pc
            .getTransceivers()
            .filter((item) => item.receiver.track?.kind === "video")
            .indexOf(event.transceiver);
          const role = videoTransceiverRole(videoIndex);
          const stream = new MediaStream([event.track]);
          if (role === "screen") {
            setRemoteScreenStream(stream);
            return;
          }
          setRemoteVideoStream(stream);
          const video = remoteVideoRef.current;
          if (video) {
            video.srcObject = stream;
            void video.play().catch(() => undefined);
          }
          return;
        }
        const remote = remoteAudioRef.current;
        if (!remote) return;
        remote.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        void remote.play().catch(() => {
          // iOS 자동 재생이 막히면 다음 터치에서 다시 재생한다.
          const retry = () => void remote.play().catch(() => undefined);
          window.addEventListener("pointerdown", retry, { once: true });
        });
      };
      pc.onconnectionstatechange = () => {
        const current = sessionRef.current;
        if (!current || current.callId !== callId) return;
        if (pc.connectionState === "connected") {
          if (connectTimerRef.current) window.clearTimeout(connectTimerRef.current);
          connectTimerRef.current = undefined;
          if (disconnectTimerRef.current) window.clearTimeout(disconnectTimerRef.current);
          disconnectTimerRef.current = undefined;
          if (restartTimerRef.current) window.clearTimeout(restartTimerRef.current);
          restartTimerRef.current = undefined;
          restartAttemptsRef.current = 0;
          // 오디오 세션/라우팅을 연결 시점에 한 번 더 적용한다(일부 기기에서 늦게 잡힌다).
          applyCallAudioSession(current.media);
          if (speakerToggleAvailable) {
            const useSpeaker = speakerOnRef.current;
            void setNativeSpeakerphone(useSpeaker);
            window.setTimeout(() => {
              if (sessionRef.current?.callId === callId) {
                void setNativeSpeakerphone(speakerOnRef.current);
              }
            }, 500);
          }
          setSession((value) =>
            value?.callId === callId
              ? {
                  ...value,
                  phase: "active",
                  connectedAt: value.connectedAt ?? Date.now(),
                  note: null,
                }
              : value,
          );
        } else if (pc.connectionState === "disconnected") {
          // 일시적 끊김은 ICE restart 로 복구를 시도하고, 20초 내 복구되지 않으면 종료한다.
          if (!disconnectTimerRef.current) {
            disconnectTimerRef.current = window.setTimeout(() => {
              disconnectTimerRef.current = undefined;
              const latest = sessionRef.current;
              if (!latest || latest.callId !== callId) return;
              if (pcRef.current?.connectionState === "connected") return;
              finish(t("call.error.disconnected"));
            }, 20_000);
          }
          if (current.direction === "outgoing" && !restartTimerRef.current) {
            restartTimerRef.current = window.setTimeout(() => {
              restartTimerRef.current = undefined;
              attemptIceRestart(pc, callId);
            }, 4_000);
          }
        } else if (pc.connectionState === "failed") {
          sendFrame({
            type: "call.end",
            conversationId: current.conversationId,
            callId,
            ...(current.peerDeviceId ? { toDeviceId: current.peerDeviceId } : {}),
            reason: "failed",
          });
          finish(t("call.error.connect"));
        }
      };
      return pc;
    },
    [attemptIceRestart, finish, monitorAudioTrack, refreshCameraDevices, sendFrame, sendSignal, speakerToggleAvailable],
  );

  const ensureConfig = useCallback(async (): Promise<CallConfig | null> => {
    const existing = configRef.current;
    if (existing) return existing.enabled ? existing : null;
    try {
      const value = await api<CallConfig>("/api/call/config");
      const normalized: CallConfig = {
        ...value,
        iceServers: normalizeIceServers(value.iceServers),
      };
      configRef.current = normalized;
      setConfig(normalized);
      return normalized.enabled ? normalized : null;
    } catch {
      return null;
    }
  }, []);

  const findPeerLabel = useCallback(
    (conversationId: string, fromUserId: string): string => {
      const conversations = queryClient.getQueryData<ConversationSummary[]>(["conversations"]);
      const conversation = conversations?.find((item) => item.id === conversationId);
      const member =
        conversation?.members.find((item) => item.id === fromUserId) ??
        (conversation?.peer?.id === fromUserId ? conversation.peer : null);
      return member?.username ? `@${member.username}` : t("call.peerFallback");
    },
    [queryClient],
  );

  const declineInternal = useCallback(
    (
      callId: string,
      conversationId: string,
      reason: "declined" | "busy" | "unsupported",
      toDeviceId?: string | null,
    ) => {
      sendFrame({
        type: "call.decline",
        conversationId,
        callId,
        reason,
        ...(toDeviceId ? { toDeviceId } : {}),
      });
    },
    [sendFrame],
  );

  /**
   * 발신 영상 통화는 **상대가 받기 전에** 내 카메라를 먼저 켜서 미리보기를 보여준다.
   * 마이크는 수락 후 연결을 만들 때 얻는다(발신 중 불필요한 녹음 방지).
   */
  const startVideoPreview = useCallback(async (): Promise<boolean> => {
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints(facingRef.current),
      });
      previewStreamRef.current = stream;
      cameraTrackRef.current = stream.getVideoTracks()[0] ?? null;
      setLocalVideoStream(stream);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
        void localVideoRef.current.play().catch(() => undefined);
      }
      return true;
    } catch {
      return false;
    }
  }, []);

  // 발신 시작
  const startCall = useCallback(
    async (input: {
      conversationId: string;
      peerUserId: string;
      peerLabel: string;
      media?: "audio" | "video";
      targetDeviceId?: string;
    }) => {
      const current = sessionRef.current;
      if (current && current.phase !== "ended" && current.phase !== "idle") return;
      const media = input.media ?? "audio";
      const cfg = await ensureConfig();
      if (!cfg || (media === "video" && !cfg.videoEnabled)) {
        setSession({
          callId: crypto.randomUUID(),
          conversationId: input.conversationId,
          peerUserId: input.peerUserId,
          peerLabel: input.peerLabel,
          peerDeviceId: input.targetDeviceId ?? null,
          direction: "outgoing",
          phase: "ended",
          media,
          muted: false,
          cameraOff: false,
          screenSharing: false,
          remoteScreenSharing: false,
          facing: "user",
          canFlipCamera: false,
          connectedAt: null,
          note: t(media === "video" ? "call.error.videoUnavailable" : "call.error.audioUnavailable"),
        });
        return;
      }
      clearTimers();
      // iOS: 발신 시작(사용자 제스처) 시점에 통화 오디오 세션을 잡아 둔다.
      applyCallAudioSession(media);
      const callId = crypto.randomUUID();
      setSession({
        callId,
        conversationId: input.conversationId,
        peerUserId: input.peerUserId,
        peerLabel: input.peerLabel,
        peerDeviceId: input.targetDeviceId ?? null,
        direction: "outgoing",
        phase: "outgoing",
        media,
        muted: false,
        cameraOff: false,
        screenSharing: false,
        remoteScreenSharing: false,
        facing: "user",
        canFlipCamera: false,
        connectedAt: null,
        note: null,
      });
      // 영상은 카메라를 먼저 켜서 내 모습을 보여준 뒤 초대를 보낸다(권한 거부 시 벨이 울리지 않게).
      if (media === "video") {
        const ready = await startVideoPreview();
        const latest = sessionRef.current;
        if (!latest || latest.callId !== callId || latest.phase !== "outgoing") {
          releaseMedia();
          return;
        }
        if (!ready) {
          finish(t("call.error.cameraPermission"));
          return;
        }
        void refreshCameraDevices();
      }
      const inviteFrame = {
        type: "call.invite",
        conversationId: input.conversationId,
        callId,
        media,
        ...(input.targetDeviceId ? { toDeviceId: input.targetDeviceId } : {}),
      };
      sendFrame(inviteFrame);
      // 벨이 울리는 동안 같은 callId 로 초대를 반복한다.
      // 수신 기기가 백그라운드였다가 알림을 눌러 열어도 남은 시간 안에 받을 수 있고,
      // 온라인 기기는 이미 울리고 있으므로 같은 callId 초대를 무시한다.
      inviteTimerRef.current = window.setInterval(() => {
        const latest = sessionRef.current;
        if (!latest || latest.callId !== callId || latest.phase !== "outgoing") return;
        sendFrame(inviteFrame);
      }, INVITE_REPEAT_MS);
      ringTimerRef.current = window.setTimeout(() => {
        const latest = sessionRef.current;
        if (latest?.callId !== callId || latest.phase !== "outgoing") return;
        sendFrame({ type: "call.cancel", conversationId: input.conversationId, callId });
        finish(t("call.error.noAnswer"));
      }, cfg.ringTimeoutSeconds * 1000);
    },
    [clearTimers, ensureConfig, finish, refreshCameraDevices, releaseMedia, sendFrame, startVideoPreview],
  );
  // 수락
  const accept = useCallback(async () => {
    const current = sessionRef.current;
    if (!current || current.phase !== "incoming") return;
    // 수락하면 뜬 통화 알림을 닫는다.
    void closeCallNotification(current.conversationId);
    // iOS: 수락 제스처 안에서 오디오 세션을 통화 모드(수화부)로 바꾼다.
    applyCallAudioSession(current.media);
    // 마이크는 제스처 안에서 바로 요청한다(모바일 브라우저 정책).
    const prefetchedAudio = current.media === "audio" ? acquireCallAudio() : null;
    prefetchedAudio?.catch(() => undefined);
    const cfg = await ensureConfig();
    if (!cfg) {
      prefetchedAudio
        ?.then((stream) => stream.getTracks().forEach((track) => track.stop()))
        .catch(() => undefined);
      declineInternal(
        current.callId,
        current.conversationId,
        "unsupported",
        current.peerDeviceId,
      );
      finish(t("call.error.audioUnavailable"));
      return;
    }
    const pc = await prepareConnection(
      cfg,
      current.callId,
      current.media,
      "answerer",
      prefetchedAudio,
    );
    if (!pc) {
      declineInternal(
        current.callId,
        current.conversationId,
        "unsupported",
        current.peerDeviceId,
      );
      return;
    }
    clearTimers();
    setSession((value) =>
      value?.callId === current.callId ? { ...value, phase: "connecting" } : value,
    );
    startConnectTimeout(current.callId);
    sendFrame({
      type: "call.accept",
      conversationId: current.conversationId,
      callId: current.callId,
      ...(current.peerDeviceId ? { toDeviceId: current.peerDeviceId } : {}),
      media: current.media,
    });
    // 상대 offer 가 먼저 도착해 있으면 바로 적용한다.
    const offer = pendingOfferRef.current;
    if (!offer) return;
    pendingOfferRef.current = null;
    try {
      await pc.setRemoteDescription(offer as RTCSessionDescriptionInit);
      await adoptRemoteTransceivers(pc);
      await flushCandidates();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendSignal({ description: { type: "answer", sdp: answer.sdp ?? "" } });
    } catch {
      finish(t("call.error.connect"));
    }
  }, [
    adoptRemoteTransceivers,
    clearTimers,
    declineInternal,
    ensureConfig,
    finish,
    flushCandidates,
    prepareConnection,
    sendFrame,
    sendSignal,
    startConnectTimeout,
  ]);

  const decline = useCallback(() => {
    const current = sessionRef.current;
    if (!current || current.phase !== "incoming") return;
    declineInternal(
      current.callId,
      current.conversationId,
      "declined",
      current.peerDeviceId,
    );
    finish(t("call.error.declined"));
  }, [declineInternal, finish]);

  const hangup = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return;
    if (current.phase === "outgoing") {
      sendFrame({
        type: "call.cancel",
        conversationId: current.conversationId,
        callId: current.callId,
      });
    } else if (current.phase !== "ended") {
      sendFrame({
        type: "call.end",
        conversationId: current.conversationId,
        callId: current.callId,
        ...(current.peerDeviceId ? { toDeviceId: current.peerDeviceId } : {}),
        reason: "hangup",
      });
    }
    finish(t("call.error.ended"));
  }, [finish, sendFrame]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const tracks = stream.getAudioTracks();
    const nextMuted = tracks.some((track) => track.enabled);
    for (const track of tracks) track.enabled = !nextMuted;
    setSession((current) => (current ? { ...current, muted: nextMuted } : current));
    if (!nextMuted) {
      // 음소거 해제 시 트랙이 인터럽트로 무음이면 다시 얻는다.
      window.setTimeout(() => recoverAudioRef.current?.(), 500);
    }
  }, []);

  const toggleCamera = useCallback(() => {
    // 발신 미리보기(수락 전)에는 localStream 이 없으므로 preview 스트림을 사용한다.
    const stream = localStreamRef.current ?? previewStreamRef.current;
    if (!stream) return;
    const tracks = stream.getVideoTracks();
    if (tracks.length === 0) return;
    const turningOff = tracks.some((track) => track.enabled);
    for (const track of tracks) track.enabled = !turningOff;
    setSession((current) => (current ? { ...current, cameraOff: turningOff } : current));
  }, []);

  /** 네이티브 음성 통화에서 수화부 ↔ 스피커를 전환한다. */
  const toggleSpeaker = useCallback(() => {
    if (!speakerToggleAvailable) return;
    setSpeakerOn((current) => {
      const next = !current;
      speakerOnRef.current = next;
      void setNativeSpeakerphone(next);
      return next;
    });
  }, [speakerToggleAvailable]);

  /**
   * 화면 공유 토글.
   *
   * 연결 시 **카메라·화면 비디오 m-line 을 미리 협상**해 두었으므로,
   * 화면 트랜시버의 송신 트랙만 갈아끼운다(`replaceTrack`). 재협상이 없어 연결이 끊기지 않고
   * 카메라 트랙은 그대로 계속 흐른다(상대는 화면+카메라를 동시에 본다).
   */
  const toggleScreenShare = useCallback(async () => {
    const current = sessionRef.current;
    if (!current || current.media !== "video") return;
    if (current.phase !== "active" && current.phase !== "connecting") return;

    const announce = (sharing: boolean) => {
      const latest = sessionRef.current;
      if (!latest) return;
      sendFrame({
        type: "call.screen",
        conversationId: latest.conversationId,
        callId: latest.callId,
        ...(latest.peerDeviceId ? { toDeviceId: latest.peerDeviceId } : {}),
        sharing,
      });
    };

    /** 공유 종료: 화면 트랙 정리 → 송신 중지 → 상태 알림. */
    const stopSharing = (display: MediaStream) => {
      if (screenStreamRef.current !== display) return;
      screenStreamRef.current = null;
      display.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      void screenSenderRef.current?.replaceTrack(null).catch(() => undefined);
      if (localScreenRef.current) localScreenRef.current.srcObject = null;
      setLocalScreenStream(null);
      setSession((value) => (value ? { ...value, screenSharing: false } : value));
      announce(false);
    };

    // 공유 중지
    if (screenStreamRef.current) {
      stopSharing(screenStreamRef.current);
      return;
    }

    if (!canShareScreen()) return;
    const sender = screenSenderRef.current;
    if (!sender) return;
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const track = display.getVideoTracks()[0];
      if (!track) {
        display.getTracks().forEach((item) => item.stop());
        return;
      }
      // 공유 도중 통화가 끝났다면 트랙만 정리한다.
      if (sessionRef.current?.callId !== current.callId) {
        display.getTracks().forEach((item) => item.stop());
        return;
      }
      await sender.replaceTrack(track);
      screenStreamRef.current = display;
      setLocalScreenStream(display);
      setSession((value) => (value ? { ...value, screenSharing: true } : value));
      announce(true);
      // 브라우저 자체의 "공유 중지" 버튼으로 끝내도 상태가 정리된다.
      track.onended = () => stopSharing(display);
    } catch {
      // 사용자가 선택 창을 닫았거나 권한이 없으면 조용히 무시한다.
    }
  }, [sendFrame]);

  /** 전면/후면 카메라 전환. 미리보기 단계에서는 미리보기만, 연결 후에는 송신 트랙을 교체한다. */
  const flipCamera = useCallback(async () => {
    const current = sessionRef.current;
    if (!current || current.media !== "video") return;
    const next = nextCameraFacing(facingRef.current);
    try {
      const incoming = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints(next),
      });
      const track = incoming.getVideoTracks()[0];
      if (!track) {
        incoming.getTracks().forEach((item) => item.stop());
        return;
      }
      const latest = sessionRef.current;
      if (!latest || latest.callId !== current.callId) {
        incoming.getTracks().forEach((item) => item.stop());
        return;
      }
      const previous = cameraTrackRef.current;
      const local = localStreamRef.current;
      // 발신 미리보기(연결 전)는 카메라 전용 스트림만 교체한다.
      if (!local) {
        previewStreamRef.current?.getTracks().forEach((item) => item.stop());
        previewStreamRef.current = incoming;
        cameraTrackRef.current = track;
        facingRef.current = next;
        setLocalVideoStream(incoming);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = incoming;
          void localVideoRef.current.play().catch(() => undefined);
        }
        setSession((value) => (value ? { ...value, facing: next } : value));
        return;
      }
      cameraTrackRef.current = track;
      facingRef.current = next;
      // 카메라 트랜시버의 트랙만 교체한다(화면 트랜시버와 별개라 공유 중에도 안전).
      if (cameraSenderRef.current) {
        await cameraSenderRef.current.replaceTrack(track).catch(() => undefined);
      }
      const merged = new MediaStream([...local.getAudioTracks(), track]);
      localStreamRef.current = merged;
      setLocalVideoStream(merged);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = merged;
        void localVideoRef.current.play().catch(() => undefined);
      }
      if (previous && previous !== track) previous.stop();
      setSession((value) => (value ? { ...value, facing: next } : value));
    } catch {
      // 장치 전환 실패는 기존 카메라를 유지한다.
    }
  }, []);

  // 서버 시그널링 처리
  useEffect(() => {
    const handle = (frame: ServerFrame) => {
      // 대상 기기가 오프라인이면 서버가 초대를 거부한다.
      if (frame.type === "error" && frame.code === "CALL_TARGET_OFFLINE") {
        const active = sessionRef.current;
        if (active && active.direction === "outgoing") {
          finish(t("call.error.peerOffline"));
        }
        return;
      }
      if (!frame.type.startsWith("call.")) return;
      const call = frame as CallServerFrame;
      // 내 다른 기기에서 시작한 시그널링은 무시한다(수신 벨이 울리지 않게).
      if (selfUserIdRef.current && call.fromUserId === selfUserIdRef.current) return;
      const current = sessionRef.current;

      if (call.type === "call.invite") {
        if (current && current.callId === call.callId) {
          // 같은 통화의 재초대(벨 반복) — 이미 울리고 있으면 그대로 둔다.
          return;
        }
        if (current && current.phase !== "ended" && current.phase !== "idle") {
          // 이미 통화 중이면 상대에게 busy 를 알린다.
          declineInternal(call.callId, call.conversationId, "busy", call.fromDeviceId);
          return;
        }
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          // 탭이 뒤에 있으면(WS 는 살아 있어도 화면이 안 보임) 시스템 알림으로도 알린다.
          void showIncomingCallNotification({
            conversationId: call.conversationId,
            callId: call.callId,
            media: call.media,
          });
        } else {
          // 탭을 보고 있으면 인앱 벨소리로 충분하므로 이전 알림을 닫는다.
          void closeCallNotification(call.conversationId);
        }
        clearTimers();
        // 발신자가 사라진 경우(크래시·네트워크 끊김)에도 무한히 울리지 않도록 로컬 타임아웃을 둔다.
        const ringLimitMs = ((configRef.current?.ringTimeoutSeconds ?? 30) + 10) * 1000;
        ringTimerRef.current = window.setTimeout(() => {
          const latest = sessionRef.current;
          if (latest?.callId !== call.callId || latest.phase !== "incoming") return;
          finish(t("call.error.noAnswer"));
        }, ringLimitMs);
        setSession({
          callId: call.callId,
          conversationId: call.conversationId,
          peerUserId: call.fromUserId,
          peerLabel: findPeerLabel(call.conversationId, call.fromUserId),
          peerDeviceId: call.fromDeviceId,
          direction: "incoming",
          phase: "incoming",
          media: call.media,
          muted: false,
          cameraOff: false,
          screenSharing: false,
          remoteScreenSharing: false,
          facing: "user",
          canFlipCamera: false,
          connectedAt: null,
          note: null,
        });
        return;
      }

      if (!current || current.callId !== call.callId) return;

      switch (call.type) {
        case "call.accepted": {
          setSession((value) =>
            value?.callId === call.callId
              ? { ...value, peerDeviceId: call.fromDeviceId }
              : value,
          );
          if (current.direction === "incoming") {
            // 다른 기기에서 먼저 받았다.
            finish(t("call.error.answeredElsewhere"));
            return;
          }
          const cfg = configRef.current;
          if (!cfg || current.phase !== "outgoing") return;
          void (async () => {
            const pc = await prepareConnection(cfg, call.callId, current.media, "offerer");
            if (!pc) {
              // 권한 거부 등으로 미디어를 못 얻으면 상대 벨을 즉시 정리한다.
              sendFrame({
                type: "call.end",
                conversationId: call.conversationId,
                callId: call.callId,
                ...(current.peerDeviceId ? { toDeviceId: current.peerDeviceId } : {}),
                reason: "failed",
              });
              return;
            }
            clearTimers();
            setSession((value) =>
              value?.callId === call.callId ? { ...value, phase: "connecting" } : value,
            );
            startConnectTimeout(call.callId);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            sendSignal({ description: { type: "offer", sdp: offer.sdp ?? "" } });
          })();
          return;
        }
        case "call.declined": {
          if (current.direction === "outgoing") {
            finish(callDeclineNote(call.reason, locale));
          } else if (current.direction === "incoming" && current.phase === "incoming") {
            // 다른 기기에서 거절했다 — 이 기기의 벨도 멈춘다.
            finish(t("call.error.declinedElsewhere"));
          }
          return;
        }
        case "call.cancelled": {
          if (current.direction === "incoming" && current.phase === "incoming") {
            finish(t("call.error.peerCancelled"));
          }
          return;
        }
        case "call.ended": {
          finish(callEndNote(call.reason, true, locale));
          return;
        }
        case "call.signal": {
          const signal = call.signal;
          void (async () => {
            const pc = pcRef.current;
            if (signal.description) {
              if (signal.description.type === "offer") {
                if (!pc) {
                  // 수락 전에 도착한 offer 는 보관한다.
                  pendingOfferRef.current = signal.description;
                  return;
                }
                try {
                  await pc.setRemoteDescription(signal.description as RTCSessionDescriptionInit);
                  await adoptRemoteTransceivers(pc);
                  await flushCandidates();
                  const answer = await pc.createAnswer();
                  await pc.setLocalDescription(answer);
                  sendSignal({ description: { type: "answer", sdp: answer.sdp ?? "" } });
                } catch {
                  finish(t("call.error.connect"));
                }
                return;
              }
              if (signal.description.type === "answer" && pc) {
                try {
                  await pc.setRemoteDescription(signal.description as RTCSessionDescriptionInit);
                  await flushCandidates();
                } catch {
                  finish(t("call.error.connect"));
                }
              }
              return;
            }
            if (signal.candidate) {
              if (!pc?.remoteDescription) {
                pendingCandidatesRef.current.push(signal.candidate as RTCIceCandidateInit);
                return;
              }
              await pc
                .addIceCandidate(signal.candidate as RTCIceCandidateInit)
                .catch(() => undefined);
            }
          })();
          return;
        }
        case "call.screen": {
          setSession((value) =>
            value?.callId === call.callId
              ? { ...value, remoteScreenSharing: call.sharing }
              : value,
          );
          return;
        }
      }
    };
    return subscribeFrames(handle);
  }, [
    adoptRemoteTransceivers,
    clearTimers,
    declineInternal,
    findPeerLabel,
    finish,
    flushCandidates,
    prepareConnection,
    sendSignal,
    startConnectTimeout,
    subscribeFrames,
  ]);

  // 언마운트 시 정리
  useEffect(() => {
    return () => {
      clearTimers();
      releaseMedia();
    };
  }, [clearTimers, releaseMedia]);

  const value = useMemo<CallContextValue>(
    () => ({
      enabled: Boolean(config?.enabled),
      videoEnabled: Boolean(config?.videoEnabled),
      session,
      startCall,
      accept,
      decline,
      hangup,
      toggleMute,
      toggleCamera,
      toggleScreenShare,
      flipCamera,
      speakerOn,
      speakerToggleAvailable,
      toggleSpeaker,
      remoteVideoRef,
      remoteCameraRef,
      localVideoRef,
      localScreenRef,
      remoteVideoStream,
      remoteScreenStream,
      localVideoStream,
      localScreenStream,
    }),
    [
      accept,
      config?.enabled,
      config?.videoEnabled,
      decline,
      flipCamera,
      hangup,
      localScreenStream,
      localVideoStream,
      remoteScreenStream,
      remoteVideoStream,
      session,
      speakerOn,
      speakerToggleAvailable,
      startCall,
      toggleCamera,
      toggleMute,
      toggleScreenShare,
      toggleSpeaker,
    ],
  );

  return (
    <CallContext.Provider value={value}>
      {children}
      {/* 원격 오디오 출력(수락 제스처 이후 재생된다). iOS 는 display:none 미디어를 재생하지 않을 수 있어 시각적으로만 숨긴다. */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        aria-hidden="true"
        tabIndex={-1}
        className="pointer-events-none fixed left-0 top-0 h-px w-px opacity-0"
      />
      <CallOverlay />
    </CallContext.Provider>
  );
}

export function useCall(): CallContextValue {
  const value = useContext(CallContext);
  if (!value) throw new Error("useCall must be used inside CallProvider");
  return value;
}

