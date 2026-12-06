import { describe, expect, it } from "vitest";

import {
  DEFAULT_IDLE_TIMEOUT_SECONDS,
  IDLE_TIMEOUT_OPTIONS,
  MAX_IDLE_TIMEOUT_SECONDS,
  MIN_IDLE_TIMEOUT_SECONDS,
  clampIdleTimeoutSeconds,
  effectiveIdleTimeoutSeconds,
  idleTimeoutDelayMs,
  idleTimeoutLabel,
} from "./idleTimeout.ts";

describe("idle timeout policy", () => {
  it("clamps values to the 1 minute ~ 4 hour range", () => {
    expect(clampIdleTimeoutSeconds(0)).toBe(MIN_IDLE_TIMEOUT_SECONDS);
    expect(clampIdleTimeoutSeconds(59)).toBe(MIN_IDLE_TIMEOUT_SECONDS);
    expect(clampIdleTimeoutSeconds(60)).toBe(60);
    expect(clampIdleTimeoutSeconds(10 * 60)).toBe(600);
    expect(clampIdleTimeoutSeconds(30 * 60)).toBe(30 * 60);
    expect(clampIdleTimeoutSeconds(60 * 60)).toBe(60 * 60);
    expect(clampIdleTimeoutSeconds(2 * 60 * 60)).toBe(2 * 60 * 60);
    expect(clampIdleTimeoutSeconds(4 * 60 * 60)).toBe(MAX_IDLE_TIMEOUT_SECONDS);
    expect(clampIdleTimeoutSeconds(4 * 60 * 60 + 1)).toBe(MAX_IDLE_TIMEOUT_SECONDS);
    expect(clampIdleTimeoutSeconds(Number.NaN)).toBe(DEFAULT_IDLE_TIMEOUT_SECONDS);
    expect(clampIdleTimeoutSeconds(90.9)).toBe(90);
  });

  it("offers minute and hour presets up to four hours", () => {
    const secondsList = IDLE_TIMEOUT_OPTIONS.map((option) => option.seconds);
    expect(secondsList).toEqual([60, 5 * 60, 10 * 60, 30 * 60, 60 * 60, 2 * 60 * 60, 4 * 60 * 60]);
    expect(secondsList.at(-1)).toBe(MAX_IDLE_TIMEOUT_SECONDS);
  });

  it("prefers the session override over the device default", () => {
    expect(effectiveIdleTimeoutSeconds(300, null)).toBe(300);
    expect(effectiveIdleTimeoutSeconds(300, 60)).toBe(60);
    expect(effectiveIdleTimeoutSeconds(1800, 600)).toBe(600);
  });

  it("labels seconds as minutes or hours when divisible", () => {
    expect(idleTimeoutLabel(60)).toBe("1분");
    expect(idleTimeoutLabel(300)).toBe("5분");
    expect(idleTimeoutLabel(1800)).toBe("30분");
    expect(idleTimeoutLabel(60 * 60)).toBe("1시간");
    expect(idleTimeoutLabel(2 * 60 * 60)).toBe("2시간");
    expect(idleTimeoutLabel(4 * 60 * 60)).toBe("4시간");
    expect(idleTimeoutLabel(90)).toBe("90초");
    expect(idleTimeoutLabel(5400)).toBe("90분");
  });

  it("does not create a timer when an administrator disabled auto logout", () => {
    expect(idleTimeoutDelayMs(300, false)).toBe(300_000);
    expect(idleTimeoutDelayMs(300, true)).toBeNull();
  });
});
