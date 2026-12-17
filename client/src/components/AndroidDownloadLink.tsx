import { Download } from "lucide-react";
import { useEffect, useState } from "react";

import { useI18n } from "../i18n.tsx";
import { api } from "../lib/api.ts";
import {
  isNativeAppShell,
  openAndroidDownload,
  type AndroidLatestRelease,
} from "../lib/appUpdate.ts";

/**
 * 로그인 화면 하단의 공개 "Android 앱 다운로드" 링크.
 * 새 폰에서 사이트를 처음 열었을 때 로그인 전에도 APK 를 받을 수 있게 한다.
 * 배포된 APK(`GET /api/android/latest`)가 없거나 이미 네이티브 앱 안이면 아무 것도 표시하지 않는다.
 */
export function AndroidDownloadLink() {
  const { t } = useI18n();
  const [latest, setLatest] = useState<AndroidLatestRelease | null>(null);

  useEffect(() => {
    if (isNativeAppShell()) return;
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

  if (!latest || isNativeAppShell()) return null;

  return (
    <p className="mt-4 text-center">
      <button
        type="button"
        onClick={() =>
          void openAndroidDownload(new URL(latest.url, window.location.origin).toString())
        }
        className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-700 underline-offset-2 hover:underline dark:text-accent-300"
      >
        <Download className="h-3.5 w-3.5" aria-hidden />
        {t("appUpdate.authLink", { version: latest.versionName })}
      </button>
    </p>
  );
}