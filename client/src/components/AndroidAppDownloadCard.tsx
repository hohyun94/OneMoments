import { Download } from "lucide-react";
import { useEffect, useState } from "react";

import { useI18n } from "../i18n.tsx";
import { api } from "../lib/api.ts";
import { openAndroidDownload, type AndroidLatestRelease } from "../lib/appUpdate.ts";
import { Button, Card } from "./ui.tsx";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}

/**
 * 기기 관리의 "Android 앱" 카드 — 사이드로드 APK 설치/업데이트 링크.
 * 서버에 배포된 APK(`GET /api/android/latest`)가 없으면 아무 것도 표시하지 않는다.
 */
export function AndroidAppDownloadCard() {
  const { t } = useI18n();
  const [latest, setLatest] = useState<AndroidLatestRelease | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api<{ latest: AndroidLatestRelease | null }>("/api/android/latest")
      .then((response) => {
        if (!cancelled) setLatest(response.latest ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!latest) return null;

  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900">{t("devices.androidAppTitle")}</h2>
          <p className="mt-1 text-xs leading-relaxed text-zinc-500">
            {t("devices.androidAppNote", {
              version: latest.versionName,
              size: formatBytes(latest.sizeBytes),
            })}
          </p>
        </div>
        <span className="shrink-0 text-[11px] text-zinc-500">v{latest.versionName}</span>
      </div>
      {latest.notes ? (
        <p className="mt-3 text-xs leading-relaxed text-zinc-500">{latest.notes}</p>
      ) : null}
      <Button
        type="button"
        size="sm"
        className="mt-3"
        onClick={() =>
          void openAndroidDownload(new URL(latest.url, window.location.origin).toString())
        }
      >
        <Download className="h-4 w-4" aria-hidden />
        {t("devices.androidAppDownload")}
      </Button>
      <p className="mt-3 break-all text-[11px] leading-relaxed text-zinc-400">
        SHA-256 {latest.sha256}
      </p>
    </Card>
  );
}