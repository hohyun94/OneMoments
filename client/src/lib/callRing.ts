/**
 * 수신 벨소리(WebAudio).
 *
 * 브라우저 자동재생 정책 때문에 사용자 제스처가 없으면 소리가 나지 않을 수 있다(조용히 무음).
 * 진동(`navigator.vibrate`)은 별도로 호출한다. 실패해도 통화 흐름을 막지 않는다.
 */
export interface Ringtone {
  stop: () => void;
}

export function startRingtone(): Ringtone | null {
  if (typeof window === "undefined") return null;
  const AudioCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return null;
  try {
    const ctx = new AudioCtor();
    void ctx.resume().catch(() => undefined);
    let stopped = false;

    const playPattern = () => {
      if (stopped || ctx.state === "closed") return;
      const now = ctx.currentTime;
      for (const [offset, frequency] of [
        [0, 880],
        [0.18, 1174],
      ] as const) {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.16, now + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.16);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(now + offset);
        oscillator.stop(now + offset + 0.18);
      }
    };

    playPattern();
    const timer = window.setInterval(playPattern, 1_400);
    return {
      stop: () => {
        if (stopped) return;
        stopped = true;
        window.clearInterval(timer);
        void ctx.close().catch(() => undefined);
      },
    };
  } catch {
    return null;
  }
}

/** 수신 중 진동 패턴(지원하지 않는 기기에서는 무시된다). */
export function vibrateIncomingCall(): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  navigator.vibrate([600, 400, 600, 400, 600]);
}

export function stopVibration(): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  navigator.vibrate(0);
}
