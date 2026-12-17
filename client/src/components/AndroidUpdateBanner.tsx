import { Download, X } from "lucide-react";
import { useEffect, useState } from "react";

import { useI18n } from "../i18n.tsx";
import {
  checkAndroidUpdate,
  openAndroidDownload,
  type AndroidUpdateInfo,
} from "../lib/appUpdate.ts";
import { Button } from "./ui.tsx";

const CHECK_INTERVAL_MS = 10 * 60_000;

/**
 * 사이드로드 Android 앱의 새 버전 배너.
 *
 * - 네이티브(Android) 앱에서만 동작한다. 앱 시작·포그라운드 복귀 시 10분에 한 번 서버에 확인한다.
 * - "다운로드" 는 APK 링크를 시스템 브라우저로 열고, 설치는 OS 설치 화면에서 진행한다.
 */
export function AndroidUpdateBanner() {
  const { t } = useI18n();
  const [update, setUpdate] = useState<AndroidUpdateInfo | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (dismissed) return;
    let cancelled = false;
    let lastCheckedAt = 0;
    const run = () => {
      if (Date.now() - lastCheckedAt < CHECK_INTERVAL_MS) return;
      lastCheckedAt = Date.now();
      void checkAndroidUpdate().then((info) => {
        if (!cancelled && info) setUpdate(info);
      });
    };
    run();
    const onVisibility = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [dismissed]);

  if (!update || dismissed) return null;

  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-16 z-50 flex justify-center px-4"
    >
      <div className="pointer-events-auto flex items-center gap-3 rounded-full border border-zinc-200 bg-white/95 px-4 py-2 text-sm shadow-lg backdrop-blur dark:border-zinc-700 dark:bg-zinc-900/95">
        <span className="text-zinc-700 dark:text-zinc-200">
          {t("appUpdate.available", { version: update.latest.versionName })}
        </span>
        <Button
          type="button"
          size="sm"
          onClick={() => void openAndroidDownload(update.latest.absoluteUrl)}
        >
          <Download className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
          {t("appUpdate.download")}
        </Button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label={t("appUpdate.dismiss")}
          className="rounded-full p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}