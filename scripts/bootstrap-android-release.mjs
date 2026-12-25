import { createHash } from "node:crypto";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// GitHub 의 latest release 자산을 가리키는 **버전 없는** 기본 URL.
// 릴리스마다 ANDROID_RELEASE_BASE_URL 을 수정하지 않아도, 새 Android release 가
// latest 가 되면 다음 bootstrap 에서 자동으로 새 latest.json/APK 를 받는다.
// (비-Android release 가 latest 가 되는 저장소라면 ANDROID_RELEASE_MANIFEST_URL 로
//  android-latest 같은 고정 채널을 지정한다.)
const DEFAULT_RELEASE_BASE =
  "https://github.com/hohyun94/OneMoments/releases/latest/download";

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 운영 컨테이너의 android-apk 볼륨이 비어 있거나 이전 버전이면 GitHub release 자산으로 맞춘다.
 * 서버 시작을 막지 않도록 호출측에서 백그라운드로 실행하고, 실패 시 다시 시도한다.
 *
 * @returns {Promise<boolean>} 이미 최신이거나 다운로드에 성공하면 true, 실패하면 false
 */
export async function bootstrapAndroidRelease() {
  const dir = path.resolve(process.env.ANDROID_APK_DIR ?? "./data/android");
  const explicitManifestUrl = process.env.ANDROID_RELEASE_MANIFEST_URL?.trim();
  const releaseBase = (
    process.env.ANDROID_RELEASE_BASE_URL ??
    (explicitManifestUrl ? new URL(".", explicitManifestUrl).toString() : DEFAULT_RELEASE_BASE)
  ).replace(/\/+$/, "");
  const manifestUrl = explicitManifestUrl || `${releaseBase}/latest.json`;
  const statusPath = path.join(dir, ".android-release-status.json");
  const recordStatus = async (status) => {
    await writeFile(
      statusPath,
      `${JSON.stringify({ ...status, at: new Date().toISOString() }, null, 2)}\n`,
      "utf8",
    ).catch(() => undefined);
  };

  const manifestPath = path.join(dir, "latest.json");
  const releaseManifestPath = path.join(dir, "release.json");
  const readLocalManifest = async (filePath) => {
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  };
  const writeManifests = async (manifest) => {
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    // 새 서버가 우선 읽는 release.json 을 먼저 쓴다. 구 컨테이너가 latest.json 을
    // 낮은 버전으로 덮어써도 release.json 은 건드리지 않는다.
    await writeFile(releaseManifestPath, text, "utf8");
    await writeFile(manifestPath, text, "utf8").catch(() => undefined);
  };
  try {
    await mkdir(dir, { recursive: true });
    await recordStatus({ ok: false, phase: "starting", manifestUrl });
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
    const localManifest = (
      await Promise.all([releaseManifestPath, manifestPath].map(readLocalManifest))
    )
      .filter(
        (candidate) =>
          candidate &&
          typeof candidate.versionCode === "number" &&
          typeof candidate.file === "string",
      )
      .sort((a, b) => b.versionCode - a.versionCode)[0] ?? null;
    const localVersionCode =
      typeof localManifest?.versionCode === "number" ? localManifest.versionCode : null;
    const localFile =
      typeof localManifest?.file === "string" &&
      /^[A-Za-z0-9._-]+\.apk$/.test(localManifest.file)
        ? localManifest.file
        : null;
    // 롤링 배포 중 구 컨테이너가 더 낮은 릴리스 URL 을 바라보고 같은 볼륨을
    // 덮어쓰는 사고를 막는다. 로컬 릴리스가 더 최신이면 그대로 둔다.
    if (
      localVersionCode !== null &&
      localVersionCode > manifest.versionCode &&
      localFile &&
      (await exists(path.join(dir, localFile)))
    ) {
      await writeManifests(localManifest);
      await recordStatus({
        ok: true,
        versionCode: localVersionCode,
        versionName:
          typeof localManifest.versionName === "string"
            ? localManifest.versionName
            : undefined,
        file: localFile,
        skipped: true,
        reason: "local release is newer",
        manifestUrl,
      });
      return true;
    }
    if (
      localManifest?.versionCode === manifest.versionCode &&
      (await exists(apkPath))
    ) {
      await writeManifests(localManifest);
      await recordStatus({
        ok: true,
        versionCode: manifest.versionCode,
        versionName: manifest.versionName,
        file: manifest.file,
        skipped: true,
        manifestUrl,
      });
      return true;
    }

    // 릴리스 자산 이름이 매니페스트의 file 과 다를 수 있어(예: -calculator.apk)
    // 명시 URL → 매니페스트 파일명 → 기존 계산기 파일명 순서로 시도한다.
    const candidates = [
      process.env.ANDROID_RELEASE_APK_URL,
      `${releaseBase}/${manifest.file}`,
      `${releaseBase}/onemoments-${manifest.versionName}-calculator.apk`,
    ].filter(
      (value, index, all) =>
        typeof value === "string" && value.length > 0 && all.indexOf(value) === index,
    );

    let bytes = null;
    let lastError = null;
    for (const apkUrl of candidates) {
      try {
        console.log(`[android-release] downloading ${apkUrl}`);
        const apkResponse = await fetch(apkUrl, { signal: AbortSignal.timeout(120_000) });
        if (!apkResponse.ok) throw new Error(`APK HTTP ${apkResponse.status}`);
        const candidateBytes = Buffer.from(await apkResponse.arrayBuffer());
        const sha256 = createHash("sha256").update(candidateBytes).digest("hex");
        if (sha256 !== manifest.sha256.toLowerCase()) {
          throw new Error("APK SHA-256 mismatch");
        }
        bytes = candidateBytes;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!bytes) throw lastError ?? new Error("no Android APK download URL");

    const tempPath = `${apkPath}.part`;
    await writeFile(tempPath, bytes);
    await rename(tempPath, apkPath);
    await writeManifests(manifest);
    console.log(`[android-release] ready ${manifest.file}`);
    await recordStatus({
      ok: true,
      versionCode: manifest.versionCode,
      versionName: manifest.versionName,
      file: manifest.file,
      manifestUrl,
    });
    return true;
  } catch (error) {
    await rm(`${manifestPath}.part`, { force: true }).catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    await recordStatus({ ok: false, error: message, manifestUrl });
    console.warn(`[android-release] skipped: ${message}`);
    return false;
  }
}

