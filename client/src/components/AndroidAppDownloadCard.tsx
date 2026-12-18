import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";

import { useI18n } from "../i18n.tsx";
import { api } from "../lib/api.ts";
import {
  isNativeAppShell,
  openAndroidDownload,
  resolveAndroidDownloadUrl,
  type AndroidLatestRelease,
} from "../lib/appUpdate.ts";
import { Button, Card } from "./ui.tsx";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}

/** 기기 관리 카드·사이드바 메뉴·로그인 링크가 같은 APK 메타데이터를 공유한다. */
function useAndroidLatest() {
  return useQuery({
    queryKey: ["android-latest"],
    queryFn: async () => {
      const response = await api<{ latest: AndroidLatestRelease | null }>(
        "/api/android/latest",
      );
      return response.latest ?? null;
    },
    staleTime: 5 * 60_000,
  });
}

/**
 * 기기 관리의 "Android 앱" 카드 — 사이드로드 APK 설치/업데이트 링크.
 * 서버에 배포된 APK(`GET /api/android/latest`)가 없으면 아무 것도 표시하지 않는다.
 */
export function AndroidAppDownloadCard() {
  const { t } = useI18n();
  const { data: latest } = useAndroidLatest();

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
          void openAndroidDownload(
            resolveAndroidDownloadUrl(latest.url, window.location.origin),
          )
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

/**
 * 로그인 화면 하단의 "Android 앱 설치" 링크.
 * 계정이 없거나 로그인 전인 사용자도 APK를 받을 수 있게 한다.
 */
export function AndroidAppFooterLink() {
  const { t } = useI18n();
  const { data: latest } = useAndroidLatest();

  if (!latest || isNativeAppShell()) return null;

  return (
    <div className="mt-4 flex justify-center">
      <button
        type="button"
        onClick={() =>
          void openAndroidDownload(
            resolveAndroidDownloadUrl(latest.url, window.location.origin),
          )
        }
        className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-600 hover:underline"
      >
        <Download className="h-3.5 w-3.5" aria-hidden />
        {t("nav.androidApp")} · v{latest.versionName}
      </button>
    </div>
  );
}

/**
 * 사이드바 하단 메뉴의 "Android 앱 설치" 항목.
 * 이미 앱 안이면 업데이트 배너가 안내하므로 중복 노출하지 않는다.
 */
export function AndroidAppMenuItem() {
  const { t } = useI18n();
  const { data: latest } = useAndroidLatest();

  if (!latest || isNativeAppShell()) return null;

  return (
    <Button
      type="button"
      variant="ghost"
      className="w-full justify-start"
      onClick={() =>
        void openAndroidDownload(
          resolveAndroidDownloadUrl(latest.url, window.location.origin),
        )
      }
      title={t("devices.androidAppNote", {
        version: latest.versionName,
        size: formatBytes(latest.sizeBytes),
      })}
    >
      <Download className="h-4 w-4" aria-hidden />
      <span className="flex-1 text-left">{t("nav.androidApp")}</span>
      <span className="text-[11px] font-normal text-zinc-400">v{latest.versionName}</span>
    </Button>
  );
}
