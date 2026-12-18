import { describe, expect, it, vi } from "vitest";

import {
  acquireCallAudio,
  callAudioConstraints,
  callAudioSessionType,
  isTerminalMediaError,
  speakerphoneForMedia,
} from "./callAudio.ts";

const stream = { getTracks: () => [] } as unknown as MediaStream;

describe("call audio", () => {
  it("routes voice calls to the earpiece and keeps video on the speaker", () => {
    expect(callAudioSessionType("audio")).toBe("play-and-record");
    expect(callAudioSessionType("video")).toBe("auto");
    expect(speakerphoneForMedia("audio")).toBe(false);
    expect(speakerphoneForMedia("video")).toBe(true);
  });

  it("requests processing-friendly microphone constraints", () => {
    expect(callAudioConstraints()).toMatchObject({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
  });

  it("retries with plain audio when a browser rejects processing constraints", async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("bad constraints", "OverconstrainedError"))
      .mockResolvedValueOnce(stream);
    await expect(acquireCallAudio(getUserMedia)).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: true });
  });

  it("does not retry when permission is denied", async () => {
    const denied = new DOMException("denied", "NotAllowedError");
    const getUserMedia = vi.fn().mockRejectedValueOnce(denied);
    await expect(acquireCallAudio(getUserMedia)).rejects.toBe(denied);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(isTerminalMediaError(denied)).toBe(true);
    expect(isTerminalMediaError(new DOMException("bad", "OverconstrainedError"))).toBe(false);
  });
});
