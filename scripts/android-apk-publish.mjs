#!/usr/bin/env node
// 사이드로드 APK 를 배포 디렉터리에 게시한다(플레이스토어를 쓰지 않는 환경용).
//
// 사용법:
//   node scripts/android-apk-publish.mjs <apk-path> [--dir <dir>] \
//     [--version-code N] [--version-name X] [--notes "변경 요약"]
//
// - 버전을 생략하면 android/version.properties(versionCode/versionName)를 읽는다.
// - 배포 디렉터리(기본: ANDROID_APK_DIR 또는 ./data/android)에 APK 를 복사하고
//   서버가 읽는 release.json + latest.json(버전·크기·SHA-256)을 갱신한 뒤 이전 APK 는 정리한다.
// - 서버는 `GET /api/android/latest`(메타데이터) · `GET /api/android/latest.apk`(다운로드)로 노출한다.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const FLAGS = new Set(["dir", "version-code", "version-name", "notes"]);

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) {
      positional.push(value);
      continue;
    }
    const key = value.slice(2);
    if (!FLAGS.has(key)) throw new Error(`Unknown option: --${key}`);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`Missing value for --${key}`);
    }
    flags[key] = next;
    index += 1;
  }
  return { positional, flags };
}

async function readVersionProperties(file) {
  try {
    const text = await readFile(file, "utf8");
    const entries = {};
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const separator = trimmed.indexOf("=");
      if (separator === -1) continue;
      entries[trimmed.slice(0, separator).trim()] = trimmed.slice(separator + 1).trim();
    }
    return entries;
  } catch {
    return {};
  }
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const apkSource = positional[0];
  if (!apkSource) {
    console.error(
      "Usage: node scripts/android-apk-publish.mjs <apk-path> [--dir <dir>] " +
        '[--version-code N] [--version-name X] [--notes "..." ]',
    );
    process.exit(1);
  }

  const versionProps = await readVersionProperties("android/version.properties");
  const versionCode = Number(flags["version-code"] ?? versionProps.versionCode);
  const versionName = flags["version-name"] ?? versionProps.versionName;
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    throw new Error("versionCode must be a positive integer (use --version-code)");
  }
  if (!versionName || versionName.length > 64) {
    throw new Error("versionName is required and must be <= 64 chars (use --version-name)");
  }

  const releaseDir = path.resolve(
    flags.dir ?? process.env.ANDROID_APK_DIR ?? "./data/android",
  );
  const safeName = versionName.replace(/[^A-Za-z0-9._-]/g, "_");
  const fileName = `onemoments-${safeName}-${versionCode}.apk`;
  const targetPath = path.join(releaseDir, fileName);

  const sourceInfo = await stat(apkSource);
  if (!sourceInfo.isFile()) throw new Error(`${apkSource} is not a file`);
  await mkdir(releaseDir, { recursive: true });
  if (path.resolve(apkSource) !== targetPath) {
    await copyFile(apkSource, targetPath);
  }

  const bytes = await readFile(targetPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const manifest = {
    versionCode,
    versionName,
    file: fileName,
    sha256,
    publishedAt: new Date().toISOString(),
    ...(flags.notes ? { notes: flags.notes } : {}),
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  await writeFile(path.join(releaseDir, "release.json"), manifestText, "utf8");
  // 구버전 서버/도구와의 호환용. 새 서버는 release.json 을 우선한다.
  await writeFile(path.join(releaseDir, "latest.json"), manifestText, "utf8");

  // 이전 APK 는 정리한다(사이드로드는 항상 최신 링크만 쓴다).
  for (const entry of await readdir(releaseDir)) {
    if (entry === fileName || !entry.endsWith(".apk")) continue;
    await rm(path.join(releaseDir, entry), { force: true });
  }

  console.log(`Published ${fileName} (${bytes.length} bytes) to ${releaseDir}`);
  console.log(`  versionCode=${versionCode} versionName=${versionName}`);
  console.log(`  sha256=${sha256}`);
  console.log("  download: /api/android/latest.apk");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});