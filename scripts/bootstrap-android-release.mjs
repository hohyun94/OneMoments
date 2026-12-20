import { createHash } from "node:crypto";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_RELEASE_BASE =
  "https://github.com/hohyun94/OneMoments/releases/download/android-3.2-23";

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 운영 컨테이너의 android-apk 볼륨이 비어 있을 때 GitHub release 자산으로 한 번 채운다.
 * 이미 latest.json 과 APK 가 있으면 아무것도 하지 않는다.
 */
export async function bootstrapAndroidRelease() {
  const dir = path.resolve(process.env.ANDROID_APK_DIR ?? "./data/android");
  const releaseBase = (process.env.ANDROID_RELEASE_BASE_URL ?? DEFAULT_RELEASE_BASE).replace(
    /\/+$/,
    "",
  );
  const manifestUrl =
    process.env.ANDROID_RELEASE_MANIFEST_URL ?? `${releaseBase}/latest.json`;
  const apkUrl =
    process.env.ANDROID_RELEASE_APK_URL ?? `${releaseBase}/onemoments-3.2-calculator.apk`;

  const manifestPath = path.join(dir, "latest.json");
  try {
    await mkdir(dir, { recursive: true });
    const manifestResponse = await fetch(manifestUrl, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!manifestResponse.ok) throw new Error(`manifest HTTP ${manifestResponse.status}`);
    const manifest = await manifestResponse.json();
    if (
      !manifest ||
      typeof manifest.file !== "string" ||
      !/^[A-Za-z0-9._-]+\.apk$/.test(manifest.file) ||
      typeof manifest.sha256 !== "string"
    ) {
      throw new Error("invalid Android release manifest");
    }
    const apkPath = path.join(dir, manifest.file);
    const localManifest = await readFile(manifestPath, "utf8")
      .then((text) => JSON.parse(text))
      .catch(() => null);
    if (
      localManifest?.versionCode === manifest.versionCode &&
      (await exists(apkPath))
    ) {
      return;
    }

    console.log(`[android-release] downloading ${manifest.file}`);
    const apkResponse = await fetch(apkUrl, { signal: AbortSignal.timeout(120_000) });
    if (!apkResponse.ok) throw new Error(`APK HTTP ${apkResponse.status}`);
    const bytes = Buffer.from(await apkResponse.arrayBuffer());
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== manifest.sha256.toLowerCase()) {
      throw new Error("APK SHA-256 mismatch");
    }
    const tempPath = `${apkPath}.part`;
    await writeFile(tempPath, bytes);
    await rename(tempPath, apkPath);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    console.log(`[android-release] ready ${manifest.file}`);
  } catch (error) {
    await rm(`${path.join(dir, "latest.json")}.part`, { force: true }).catch(() => undefined);
    console.warn(`[android-release] skipped: ${error instanceof Error ? error.message : error}`);
  }
}
