import { afterEach, describe, expect, it, vi } from "vitest";

import { startRingtone } from "./callRing.ts";

describe("call ringtone", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("returns null when WebAudio is unavailable", () => {
    expect(startRingtone()).toBeNull();
  });

  it("repeats a two-tone pattern while ringing and stops cleanly", () => {
    vi.useFakeTimers();
    const setIntervalFn = globalThis.setInterval.bind(globalThis);
    const clearIntervalFn = globalThis.clearInterval.bind(globalThis);
    const tones: string[] = [];
    let closed = false;

    class FakeAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      resume() {
        return Promise.resolve();
      }
      close() {
        closed = true;
        this.state = "closed";
        return Promise.resolve();
      }
      createOscillator() {
        const oscillator = {
          type: "sine",
          frequency: { value: 0 },
          connect: () => undefined,
          start: () => {
            tones.push(`start:${oscillator.frequency.value}`);
          },
          stop: () => {
            tones.push(`stop:${oscillator.frequency.value}`);
          },
        };
        return oscillator;
      }
      createGain() {
        return {
          gain: {
            setValueAtTime: () => undefined,
            exponentialRampToValueAtTime: () => undefined,
          },
          connect: () => undefined,
        };
      }
    }

    vi.stubGlobal("window", {
      AudioContext: FakeAudioContext,
      setInterval: setIntervalFn,
      clearInterval: clearIntervalFn,
    });

    const ringtone = startRingtone();
    expect(ringtone).not.toBeNull();
    // 첫 패턴: 두 음(880Hz, 1174Hz) 시작.
    expect(tones.filter((tone) => tone.startsWith("start:"))).toHaveLength(2);

    vi.advanceTimersByTime(1_400);
    expect(tones.filter((tone) => tone.startsWith("start:"))).toHaveLength(4);

    ringtone?.stop();
    vi.advanceTimersByTime(2_800);
    expect(tones.filter((tone) => tone.startsWith("start:"))).toHaveLength(4);
    expect(closed).toBe(true);
  });
});
