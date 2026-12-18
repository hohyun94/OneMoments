import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * 모바일 브라우저/네이티브에서 음성 통화를 "전화처럼" 다루기 위한 오디오 유틸.
 *
 * - iOS Safari: `navigator.audioSession.type = "play-and-record"` 로 수화부(earpiece) 라우팅을 요청한다.
 *   (WebKit 은 getUserMedia 시 자동 추론하지만, 명시하면 무음 스위치·잠금 상태에서도 통화 오디오가 유지된다.)
 * - 안드로이드 래퍼: Web Audio 로 수화부/스피커를 바꿀 수 없으므로 네이티브 `CallAudio` 플러그인
 *   (`AudioManager`)으로 라우팅한다. 모바일 브라우저(Chrome Android)는 earpiece 선택 API 가 없다.
 * - 마이크 제약은 일부 모바일 브라우저가 처리 옵션을 거부할 수 있어 기본 오디오로 재시도한다.
 */

interface CallAudioPlugin {
  /** true = 스피커, false = 수화부. */
  setSpeakerphone(options: { on: boolean }): Promise<void>;
  /** 통화 종료 후 오디오 모드를 기본값으로 되돌린다. */
  reset(): Promise<void>;
}

const CallAudio = registerPlugin<CallAudioPlugin>("CallAudio");

interface AudioSessionLike {
  type: string;
}

function audioSession(): AudioSessionLike | null {
  if (typeof navigator === "undefined") return null;
  const session = (navigator as Navigator & { audioSession?: AudioSessionLike }).audioSession;
  return session ?? null;
}

/** 음성 통화는 play-and-record(수화부·마이크), 영상 통화는 기본(스피커) 라우팅을 쓴다. */
export function callAudioSessionType(media: "audio" | "video"): "play-and-record" | "auto" {
  return media === "audio" ? "play-and-record" : "auto";
}

/** 통화 시작 시 iOS 오디오 세션을 통화 모드로 바꾼다(미지원 브라우저는 무시). */
export function applyCallAudioSession(media: "audio" | "video"): void {
  const session = audioSession();
  if (!session) return;
  try {
    session.type = callAudioSessionType(media);
  } catch {
    // 구버전 Safari 등에서 값이 지원되지 않으면 무시한다.
  }
}

/** 통화 종료 후 오디오 세션을 기본값으로 되돌린다. */
export function resetCallAudioSession(): void {
  const session = audioSession();
  if (!session) return;
  try {
    session.type = "auto";
  } catch {
    // ignore
  }
}

/** 수화부/스피커 제어가 가능한 안드로이드 네이티브 래퍼인지. */
export function nativeCallAudioAvailable(): boolean {
  return (
    Capacitor.isNativePlatform() &&
    Capacitor.getPlatform() === "android" &&
    Capacitor.isPluginAvailable("CallAudio")
  );
}

/** 네이티브 오디오 라우팅(안드로이드 래퍼 전용). true = 스피커, false = 수화부. */
export async function setNativeSpeakerphone(on: boolean): Promise<void> {
  if (!nativeCallAudioAvailable()) return;
  try {
    await CallAudio.setSpeakerphone({ on });
  } catch {
    // 구버전 APK 등에서 실패해도 통화는 계속한다.
  }
}

/** 통화 종료 시 네이티브 오디오 모드를 복원한다. */
export async function resetNativeCallAudio(): Promise<void> {
  if (!nativeCallAudioAvailable()) return;
  try {
    await CallAudio.reset();
  } catch {
    // ignore
  }
}

/** 기본 라우팅: 음성 통화는 수화부(false), 영상 통화는 스피커(true). */
export function speakerphoneForMedia(media: "audio" | "video"): boolean {
  return media === "video";
}

/** 통화용 마이크 제약(에코·잡음 억제). */
export function callAudioConstraints(): MediaTrackConstraints {
  return { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
}

type GetUserMedia = (constraints: MediaStreamConstraints) => Promise<MediaStream>;

/** 재시도해도 결과가 바뀌지 않는 오류(권한·장치·보안). */
export function isTerminalMediaError(error: unknown): boolean {
  const name = error instanceof DOMException ? error.name : "";
  return (
    name === "NotAllowedError" ||
    name === "SecurityError" ||
    name === "NotFoundError" ||
    name === "NotReadableError"
  );
}

/**
 * 통화용 마이크 스트림을 얻는다.
 * 일부 모바일 브라우저는 echoCancellation 등 처리 옵션을 거부하므로 기본 오디오로 한 번 더 시도한다.
 * 권한 거부/장치 없음은 재시도하지 않고 그대로 던진다.
 */
export async function acquireCallAudio(
  getUserMedia: GetUserMedia = (constraints) => navigator.mediaDevices.getUserMedia(constraints),
): Promise<MediaStream> {
  try {
    return await getUserMedia({ audio: callAudioConstraints() });
  } catch (error) {
    if (isTerminalMediaError(error)) throw error;
    return getUserMedia({ audio: true });
  }
}
