import { describe, expect, it } from "vitest";

import { isNewerVersionCode, resolveAndroidDownloadUrl } from "./appUpdate.ts";

describe("android app update check", () => {
  it("treats a higher versionCode as newer", () => {
    expect(isNewerVersionCode(1, 2)).toBe(true);
    expect(isNewerVersionCode(2, 2)).toBe(false);
    expect(isNewerVersionCode(3, 2)).toBe(false);
  });

  it("never reports an invalid latest versionCode as newer", () => {
    expect(isNewerVersionCode(0, Number.NaN)).toBe(false);
    expect(isNewerVersionCode(Number.NaN, 5)).toBe(false);
  });

  it("resolves the server-relative APK URL against the current origin", () => {
    expect(
      resolveAndroidDownloadUrl("/api/android/latest.apk", "https://one.rlab.monster"),
    ).toBe("https://one.rlab.monster/api/android/latest.apk");
    expect(
      resolveAndroidDownloadUrl(
        "https://cdn.example.com/onemoments.apk",
        "https://one.rlab.monster",
      ),
    ).toBe("https://cdn.example.com/onemoments.apk");
  });
});