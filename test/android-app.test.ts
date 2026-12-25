import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestContext, type TestContext } from "./support/context.js";

let ctx: TestContext;
let apkDir: string;

beforeAll(async () => {
  apkDir = await mkdtemp(path.join(tmpdir(), "onemoments-android-"));
  ctx = await createTestContext({ androidApkDir: apkDir });
});

afterAll(async () => {
  await ctx.close();
  await rm(apkDir, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const entry of await readdir(apkDir)) {
    await rm(path.join(apkDir, entry), { force: true });
  }
});

async function writeManifest(manifest: unknown, name = "latest.json"): Promise<void> {
  await writeFile(path.join(apkDir, name), JSON.stringify(manifest));
}

describe("android sideload release", () => {
  it("reports no release before anything is published", async () => {
    const latest = await fetch(`${ctx.baseUrl}/api/android/latest`);
    expect(latest.status).toBe(200);
    expect(await latest.json()).toEqual({ latest: null });

    const download = await fetch(`${ctx.baseUrl}/api/android/latest.apk`);
    expect(download.status).toBe(404);
    const body = (await download.json()) as { error: { code: string } };
    expect(body.error.code).toBe("ANDROID_RELEASE_NOT_FOUND");
  });

  it("serves the published APK with checksum headers", async () => {
    const bytes = Buffer.from("fake-apk-binary-payload", "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const file = "onemoments-1.1-2.apk";
    await writeFile(path.join(apkDir, file), bytes);
    await writeManifest({
      versionCode: 2,
      versionName: "1.1",
      file,
      sha256,
      publishedAt: "2026-12-04T00:00:00.000Z",
      notes: "통화 알림 안정화",
    });

    const latest = await fetch(`${ctx.baseUrl}/api/android/latest`);
    expect(latest.status).toBe(200);
    expect(latest.headers.get("cache-control")).toBe("no-store");
    expect(await latest.json()).toEqual({
      latest: {
        versionCode: 2,
        versionName: "1.1",
        sizeBytes: bytes.length,
        sha256,
        publishedAt: "2026-12-04T00:00:00.000Z",
        notes: "통화 알림 안정화",
        url: "/api/android/latest.apk",
      },
    });

    const download = await fetch(`${ctx.baseUrl}/api/android/latest.apk`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/vnd.android.package-archive");
    expect(download.headers.get("content-disposition")).toBe(`attachment; filename="${file}"`);
    expect(download.headers.get("x-android-sha256")).toBe(sha256);
    expect(download.headers.get("content-length")).toBe(String(bytes.length));
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    const received = Buffer.from(await download.arrayBuffer());
    expect(received.equals(bytes)).toBe(true);
    // 서버가 실제로 내보낸 바이트가 매니페스트의 해시와 일치한다.
    expect(createHash("sha256").update(received).digest("hex")).toBe(sha256);
  });

  it("prefers the newer release.json over a stale latest.json", async () => {
    const oldBytes = Buffer.from("old-apk", "utf8");
    const newBytes = Buffer.from("new-apk", "utf8");
    const oldSha = createHash("sha256").update(oldBytes).digest("hex");
    const newSha = createHash("sha256").update(newBytes).digest("hex");
    await writeFile(path.join(apkDir, "onemoments-1.0-1.apk"), oldBytes);
    await writeFile(path.join(apkDir, "onemoments-1.1-2.apk"), newBytes);
    await writeManifest({
      versionCode: 1,
      versionName: "1.0",
      file: "onemoments-1.0-1.apk",
      sha256: oldSha,
    });
    await writeManifest(
      {
        versionCode: 2,
        versionName: "1.1",
        file: "onemoments-1.1-2.apk",
        sha256: newSha,
      },
      "release.json",
    );

    const latest = await fetch(`${ctx.baseUrl}/api/android/latest`);
    const body = (await latest.json()) as { latest: { versionCode: number; sha256: string } };
    expect(body.latest.versionCode).toBe(2);
    expect(body.latest.sha256).toBe(newSha);

    const download = await fetch(`${ctx.baseUrl}/api/android/latest.apk`);
    expect(download.headers.get("x-android-sha256")).toBe(newSha);
    expect(Buffer.from(await download.arrayBuffer()).equals(newBytes)).toBe(true);
  });

  it("reports bootstrap state publicly but protects manual sync", async () => {
    const bytes = Buffer.from("fake-apk-for-status", "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const file = "onemoments-1.1-2.apk";
    await writeFile(path.join(apkDir, file), bytes);
    await writeManifest({
      versionCode: 2,
      versionName: "1.1",
      file,
      sha256,
    });

    const status = await fetch(`${ctx.baseUrl}/api/android/status`);
    expect(status.status).toBe(200);
    expect(status.headers.get("cache-control")).toBe("no-store");
    const body = (await status.json()) as {
      status: unknown;
      release: { versionCode: number; file: string } | null;
      bootstrapEnabled: boolean;
    };
    expect(body.release).toEqual({
      versionCode: 2,
      versionName: "1.1",
      file,
      sha256,
      sizeBytes: bytes.length,
    });
    expect(typeof body.bootstrapEnabled).toBe("boolean");

    const anonymousSync = await fetch(`${ctx.baseUrl}/api/android/sync`, { method: "POST" });
    expect(anonymousSync.status).toBe(401);

    const forgedSync = await fetch(`${ctx.baseUrl}/api/android/sync`, {
      method: "POST",
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(forgedSync.status).toBe(401);
  });

  it("ignores manifests that point outside the release directory", async () => {
    const outside = path.join(path.dirname(apkDir), `outside-${Date.now()}.apk`);
    await writeFile(outside, "secret-not-an-apk");
    try {
      await writeManifest({
        versionCode: 3,
        versionName: "1.2",
        file: `../${path.basename(outside)}`,
        sha256: "a".repeat(64),
      });
      const latest = await fetch(`${ctx.baseUrl}/api/android/latest`);
      expect(await latest.json()).toEqual({ latest: null });
      const download = await fetch(`${ctx.baseUrl}/api/android/latest.apk`);
      expect(download.status).toBe(404);
    } finally {
      await rm(outside, { force: true });
    }
  });

  it("treats a missing APK or an invalid manifest as unpublished", async () => {
    await writeManifest({
      versionCode: 2,
      versionName: "1.1",
      file: "onemoments-1.1-2.apk",
      sha256: "b".repeat(64),
    });
    const missingApk = await fetch(`${ctx.baseUrl}/api/android/latest`);
    expect(await missingApk.json()).toEqual({ latest: null });

    await writeFile(path.join(apkDir, "onemoments-1.1-2.apk"), "x");
    await writeManifest({ versionCode: 0, versionName: "", file: "x.apk", sha256: "short" });
    const invalid = await fetch(`${ctx.baseUrl}/api/android/latest`);
    expect(await invalid.json()).toEqual({ latest: null });
  });
});
