import { ExternalLink, MapPin } from "lucide-react";
import { useEffect, useState } from "react";

import { useI18n } from "../i18n.tsx";
import { renderStaticMap } from "../lib/staticMap.ts";
import { cn } from "./ui.tsx";

/**
 * 받은 좌표 주변의 타일을 브라우저에서 합성해 지도 미리보기를 보여준다.
 * 서버에는 좌표나 이미지를 보내지 않는다.
 */
export function StaticMapPreview({
  lat,
  lng,
  tileUrl,
  href,
  className,
  height = 176,
}: {
  lat: number;
  lng: number;
  tileUrl: string | null | undefined;
  href?: string;
  className?: string;
  height?: number;
}) {
  const { t } = useI18n();
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(tileUrl));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!tileUrl) {
      setPreviewUrl(null);
      setLoading(false);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setPreviewUrl(null);
    setLoading(true);
    setFailed(false);
    void renderStaticMap({
      lat,
      lng,
      tileUrl,
      zoom: 16,
      width: 640,
      height: 320,
      signal: controller.signal,
    })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setPreviewUrl(objectUrl);
      })
      .catch((caught) => {
        if (
          controller.signal.aborted ||
          (caught instanceof DOMException && caught.name === "AbortError")
        ) {
          return;
        }
        setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [lat, lng, tileUrl]);

  if (!tileUrl) return null;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100",
        className,
      )}
      style={{ height }}
    >
      {previewUrl ? (
        href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("msg.openInMap")}
            className="block h-full"
          >
            <img
              src={previewUrl}
              alt={t("msg.mapPreviewAlt")}
              className="h-full w-full object-cover"
            />
          </a>
        ) : (
          <img
            src={previewUrl}
            alt={t("msg.mapPreviewAlt")}
            className="h-full w-full object-cover"
          />
        )
      ) : loading ? (
        <div className="flex h-full items-center justify-center text-[11px] text-zinc-500">
          {t("msg.mapLoading")}
        </div>
      ) : failed ? (
        <div className="flex h-full items-center justify-center px-3 text-center text-[11px] text-zinc-500">
          {t("msg.mapUnavailable")}
        </div>
      ) : null}
    </div>
  );
}
