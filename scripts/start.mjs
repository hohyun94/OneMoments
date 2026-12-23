import { execFile, execFileSync } from "node:child_process";

const migrateOnStart = (process.env.MIGRATE_ON_START ?? "true").toLowerCase() !== "false";

if (migrateOnStart) {
  console.log("[start] applying database migrations");
  execFileSync(process.execPath, ["scripts/migrate.mjs"], {
    stdio: "inherit",
    env: process.env,
  });
} else {
  console.log("[start] MIGRATE_ON_START=false — skipping migrations");
}

// 위치 공유 정리는 별도 cron 이 없어도 동작하도록 앱 프로세스에서 하루 1회 실행한다.
const cleanupHours = Number(process.env.LOCATION_CLEANUP_INTERVAL_HOURS ?? "24");
if (Number.isFinite(cleanupHours) && cleanupHours > 0) {
  const intervalMs = cleanupHours * 60 * 60 * 1000;
  const runCleanup = () => {
    execFile(
      process.execPath,
      ["scripts/cleanup-location.mjs"],
      { env: process.env },
      (error, stdout, stderr) => {
        if (error) {
          console.error("[cleanup] location cleanup failed", error.message);
          return;
        }
        if (stdout.trim()) console.log(stdout.trim());
        if (stderr.trim()) console.error(stderr.trim());
      },
    );
  };
  setTimeout(runCleanup, 60_000).unref();
  setInterval(runCleanup, intervalMs).unref();
  console.log(`[cleanup] location cleanup every ${cleanupHours}h`);
}

if (
  process.env.NODE_ENV === "production" &&
  (process.env.ANDROID_RELEASE_BOOTSTRAP ?? "true").toLowerCase() !== "false"
) {
  const { bootstrapAndroidRelease } = await import("./bootstrap-android-release.mjs");
  const retryMinutes = Number(process.env.ANDROID_RELEASE_RETRY_MINUTES ?? "5");
  const retryMs = Number.isFinite(retryMinutes) && retryMinutes > 0
    ? retryMinutes * 60_000
    : 0;
  // 서버 시작을 막지 않는다. 다운로드가 느리거나 GitHub 가 잠시 실패해도
  // 기존 볼륨으로 먼저 서비스하고, 백그라운드에서 최신 APK 로 맞춘다.
  const ensureAndroidRelease = async (attempt) => {
    if (await bootstrapAndroidRelease()) return;
    if (retryMs === 0) return;
    console.warn(
      `[android-release] retrying in ${retryMinutes}m (attempt ${attempt + 1})`,
    );
    setTimeout(() => void ensureAndroidRelease(attempt + 1), retryMs).unref();
  };
  void ensureAndroidRelease(1);
}

await import("../dist/server.js");
