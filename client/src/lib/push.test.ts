import { describe, expect, it } from "vitest";

import { autoPushAction } from "./push.ts";

describe("auto web push defaults", () => {
  it("subscribes silently when permission is already granted", () => {
    expect(
      autoPushAction({
        supported: true,
        permission: "granted",
        optedOut: false,
        prompted: false,
      }),
    ).toBe("subscribe");
  });

  it("asks once from a user gesture when permission is still default", () => {
    expect(
      autoPushAction({
        supported: true,
        permission: "default",
        optedOut: false,
        prompted: false,
      }),
    ).toBe("prompt");
    // 같은 탭 세션에서 이미 물었으면 다시 묻지 않는다.
    expect(
      autoPushAction({
        supported: true,
        permission: "default",
        optedOut: false,
        prompted: true,
      }),
    ).toBe("skip");
  });

  it("never auto-enables after an explicit opt-out, a denial, or on unsupported browsers", () => {
    expect(
      autoPushAction({
        supported: true,
        permission: "granted",
        optedOut: true,
        prompted: false,
      }),
    ).toBe("skip");
    expect(
      autoPushAction({
        supported: true,
        permission: "denied",
        optedOut: false,
        prompted: false,
      }),
    ).toBe("skip");
    expect(
      autoPushAction({
        supported: false,
        permission: "granted",
        optedOut: false,
        prompted: false,
      }),
    ).toBe("skip");
  });
});