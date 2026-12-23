import { ExternalLink, MapPin } from "lucide-react";
import { useEffect, useState } from "react";

import {
  formatAccuracy,
  formatCoordinates,
  locationMapLink,
  type LocationPayload,
} from "../lib/location.ts";
import { renderStaticMap } from "../lib/staticMap.ts";
import { useReverseGeocode } from "../lib/useReverseGeocode.ts";
import { cn } from "./ui.tsx";
import { useI18n } from "../i18n.tsx";

/** 암호화된 위치 공유 메시지를 주소·정적 지도와 함께 카드로 보여준다. */
export function LocationCard({
  location,
  own,
  mapTileUrl,
}: {
  location: LocationPayload;
  own: boolean;
  mapTileUrl?: string | null;
}) {
  const { t, locale } = useI18n();
  const title = location.label?.trim() || t("card.sharedLocation");
  const address = useReverseGeocode(location.lat, location.lng, locale);
  const [mapPreviewUrl, setMapPreviewUrl] = useState<string | null>(null);
  const [mapLoading, setMapLoading] = useState(Boolean(mapTileUrl));
  const [mapFailed, setMapFailed] = useState(false);

  // 지도는 발신자/수신자 브라우저에서 타일을 합성한다. 서버에는 좌표를 보내지 않는다.
  useEffect(() => {
    if (!mapTileUrl) {
      setMapPreviewUrl(null);
      setMapLoading(false);
      setMapFailed(false);
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setMapPreviewUrl(null);
    setMapLoading(true);
    setMapFailed(false);
    void renderStaticMap({
      lat: location.lat,
      lng: location.lng,
      tileUrl: mapTileUrl,
      zoom: 16,
      width: 480,
      height: 240,
      signal: controller.signal,
    })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setMapPreviewUrl(objectUrl);
      })
      .catch((caught) => {
        if (
          controller.signal.aborted ||
          (caught instanceof DOMException && caught.name === "AbortError")
        ) {
          return;
        }
        setMapFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setMapLoading(false);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [location.lat, location.lng, mapTileUrl]);

  return (
    <div
      data-testid="location-card"
      className={cn(
        "max-w-[18rem] rounded-xl border p-2.5",
        own ? "border-accent-400/40 bg-accent-500/20" : "border-zinc-200 bg-zinc-50",
      )}
    >
      {mapTileUrl ? (
        <div className="mb-2 overflow-hidden rounded-lg border border-black/10 bg-zinc-100">
          {mapPreviewUrl ? (
            <a
              href={locationMapLink(location)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("msg.openInMap")}
              className="block"
            >
              <img
                src={mapPreviewUrl}
                alt={t("msg.mapPreviewAlt")}
                className="h-32 w-full object-cover"
                loading="lazy"
              />
            </a>
          ) : mapLoading ? (
            <div className="flex h-32 items-center justify-center text-[11px] text-zinc-500">
              {t("msg.mapLoading")}
            </div>
          ) : mapFailed ? (
            <div className="flex h-32 items-center justify-center px-3 text-center text-[11px] text-zinc-500">
              {t("msg.mapUnavailable")}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="flex items-start gap-2">
        <span
          className={cn(
            "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
            own ? "bg-white/25 text-accent-contrast" : "bg-accent-100 text-accent-700",
          )}
        >
          <MapPin className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{title}</p>
          {address ? (
            <p
              data-testid="location-address"
              className={cn(
                "mt-0.5 break-words text-xs font-medium leading-snug",
                own ? "text-accent-contrast" : "text-zinc-900",
              )}
            >
              {address}
            </p>
          ) : (
            <p
              data-testid="location-coordinates"
              className={cn(
                "font-mono text-[11px]",
                own ? "text-accent-contrast/80" : "text-zinc-600",
              )}
            >
              {formatCoordinates(location)}
            </p>
          )}
          <p className={cn("text-[11px]", own ? "text-accent-contrast/80" : "text-zinc-500")}>
            {formatAccuracy(location.accuracy)}
          </p>
        </div>
      </div>
      {(address || mapTileUrl) ? (
        <p
          className={cn(
            "mt-2 text-[10px] leading-relaxed",
            own ? "text-accent-contrast/70" : "text-zinc-400",
          )}
        >
          {t("msg.mapPrivacyNote")}
        </p>
      ) : null}
      <a
        href={locationMapLink(location)}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          "mt-2 inline-flex items-center gap-1 text-xs font-medium underline underline-offset-2",
          own ? "text-white" : "text-accent-700",
        )}
      >
        {t("msg.openInMap")}
        <ExternalLink className="h-3 w-3" aria-hidden />
      </a>
    </div>
  );
}
