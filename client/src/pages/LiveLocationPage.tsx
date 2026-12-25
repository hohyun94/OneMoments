import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, ArrowLeft, Copy, ExternalLink, MapPin, Radio, Share2, Square } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { Alert, Avatar, Button, Card, Input, Label, Spinner, cn } from "../components/ui.tsx";
import { StaticMapPreview } from "../components/StaticMapPreview.tsx";
import { useI18n } from "../i18n.tsx";
import { useSession } from "../session.tsx";
import { api } from "../lib/api.ts";
import { formatRelativeTime } from "../lib/format.ts";
import {
  LocationRequestError,
  locationFailureMessage,
  type CurrentLocation,
} from "../lib/geolocation.ts";
import {
  isNativeApp,
  openLocationSettings,
  startLocationWatch,
  supportsBackgroundLocation,
} from "../lib/nativeLocation.ts";
import {
  LIVE_LOCATION_TTL_OPTIONS,
  LIVE_SHARE_FRESH_MS,
  createLiveShare,
  decryptLivePoint,
  fetchLivePoints,
  fetchLiveShare,
  fetchLiveShares,
  pushLivePoint,
  revokeLiveShare,
  type LivePoint,
} from "../lib/liveLocation.ts";
import { formatAccuracy, formatCoordinates, locationMapLink } from "../lib/location.ts";
import { useReverseGeocode } from "../lib/useReverseGeocode.ts";
import type { ContactView } from "../types.ts";

const TTL_OPTIONS = LIVE_LOCATION_TTL_OPTIONS;
/** 위치 전송 간격(ms). 서버 한도(120/분)보다 훨씬 느리게 유지한다. */
const PUSH_INTERVAL_MS = 30_000;
const POLL_INTERVAL_MS = 15_000;

/** 남은 시간을 로케일 표기로 표시한다(예: "13분 후"). */
function formatRemaining(expiresAt: string, locale: string): string {
  const ms = Date.parse(expiresAt) - Date.now();
  if (Number.isNaN(ms)) return "";
  if (ms <= 0) return "";
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return formatter.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return formatter.format(hours, "hour");
  return formatter.format(Math.round(hours / 24), "day");
}

export function LiveLocationPage() {
  const { t, locale } = useI18n();
  const { session, identity, mapTileUrl } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedShareId = searchParams.get("share");
  const focusedMode = requestedShareId !== null;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const appliedShareRef = useRef<string | null>(null);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [viewers, setViewers] = useState<string[]>([]);
  const [ttlMinutes, setTtlMinutes] = useState<number>(60);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [myLocation, setMyLocation] = useState<CurrentLocation | null>(null);
  const [pushedAt, setPushedAt] = useState<string | null>(null);
  const [latest, setLatest] = useState<LivePoint | null>(null);
  const [decrypted, setDecrypted] = useState<{
    lat: number;
    lng: number;
    accuracy: number;
    at: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const myAddress = useReverseGeocode(myLocation?.lat, myLocation?.lng, locale);
  const receivedAddress = useReverseGeocode(decrypted?.lat, decrypted?.lng, locale);
  const receivedFresh =
    decrypted !== null &&
    Number.isFinite(Date.parse(decrypted.at)) &&
    Date.now() - Date.parse(decrypted.at) <= LIVE_SHARE_FRESH_MS;

  const sharesQuery = useQuery({
    queryKey: ["live-shares"],
    queryFn: fetchLiveShares,
    refetchInterval: POLL_INTERVAL_MS * 2,
  });
  const contactsQuery = useQuery({
    queryKey: ["contacts"],
    queryFn: () => api<{ contacts: ContactView[] }>("/api/contacts").then((r) => r.contacts),
  });
  const detailQuery = useQuery({
    queryKey: ["live-share", selectedId],
    queryFn: () => fetchLiveShare(selectedId as string),
    enabled: Boolean(selectedId),
  });

  const shares = sharesQuery.data ?? [];
  useEffect(() => {
    if (selectedId && !shares.some((share) => share.id === selectedId)) setSelectedId(null);
    if (
      requestedShareId &&
      requestedShareId !== appliedShareRef.current &&
      shares.some((share) => share.id === requestedShareId)
    ) {
      appliedShareRef.current = requestedShareId;
      setSelectedId(requestedShareId);
      return;
    }
    if (!focusedMode && !selectedId && shares.length > 0) setSelectedId(shares[0]!.id);
  }, [shares, selectedId, requestedShareId, focusedMode]);

  const share = shares.find((item) => item.id === selectedId) ?? null;
  const contacts = useMemo(
    () => (contactsQuery.data ?? []).filter((contact) => !contact.blockedByMe && !contact.blockedMe),
    [contactsQuery.data],
  );

  const latestRef = useRef<CurrentLocation | null>(null);
  const lastPushRef = useRef(0);
  const native = isNativeApp();
  const canBackground = supportsBackgroundLocation();
  const [background, setBackground] = useState(canBackground);

  // 공유 중이면 위치를 계속 추적한다(웹: 화면 켜진 동안, 앱: 백그라운드 가능).
  useEffect(() => {
    if (!sharingId) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void startLocationWatch({
      background,
      // 상태 표시줄 알림은 중립 문구로 둔다(백그라운드 동작을 드러내지 않는다).
      backgroundTitle: "OneMoments",
      backgroundMessage: t("live.backgroundNotify"),
      onLocation: (next) => {
        latestRef.current = next;
        setMyLocation(next);
      },
      onError: (code) => setError(locationFailureMessage(code)),
    })
      .then((dispose) => {
        if (cancelled) dispose();
        else stop = dispose;
      })
      .catch(() => {
        if (!cancelled) setError(t("live.failed"));
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [sharingId, background, t]);

  // 30초에 한 번만 전송한다(배터리·서버 부하·프라이버시).
  useEffect(() => {
    if (!sharingId || !myLocation || !identity) return;
    if (Date.now() - lastPushRef.current < PUSH_INTERVAL_MS) return;
    lastPushRef.current = Date.now();
    let cancelled = false;
    void (async () => {
      try {
        const detail = await fetchLiveShare(sharingId);
        const devices = detail.viewers.flatMap((member) => member.devices);
        const created = await pushLivePoint({
          identity,
          shareId: sharingId,
          devices,
          location: {
            lat: myLocation.lat,
            lng: myLocation.lng,
            accuracy: myLocation.accuracy,
            ...(label.trim() ? { label: label.trim() } : {}),
          },
        });
        if (cancelled) return;
        setPushedAt(created.createdAt);
        await queryClient.invalidateQueries({ queryKey: ["live-shares"] });
      } catch {
        if (!cancelled) setError(t("live.failed"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [myLocation, sharingId, identity, label, queryClient, t]);

  // 선택한 공유의 최근 지점을 주기적으로 가져온다.
  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const points = await fetchLivePoints(selectedId);
        if (!cancelled) setLatest(points[0] ?? null);
      } catch {
        /* 다음 주기에 다시 시도한다. */
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedId]);

  // 최신 지점을 이 기기 봉투로 복호화한다.
  useEffect(() => {
    if (!latest || !identity || !session || !selectedId) return;
    let cancelled = false;
    void decryptLivePoint({
      identity,
      shareId: selectedId,
      deviceId: session.deviceId,
      point: latest,
    })
      .then((location) => {
        if (!cancelled && location) {
          setDecrypted({
            lat: location.lat,
            lng: location.lng,
            accuracy: location.accuracy,
            at: location.at,
          });
        }
      })
      .catch(() => {
        if (!cancelled) setDecrypted(null);
      });
    return () => {
      cancelled = true;
    };
  }, [latest, identity, session, selectedId]);

  const start = useCallback(async () => {
    if (!identity || viewers.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createLiveShare({
        viewerUserIds: viewers,
        ttlMinutes,
        ...(label.trim() ? { label: label.trim() } : {}),
      });
      lastPushRef.current = 0;
      setSharingId(created.shareId);
      setSelectedId(created.shareId);
      setViewers([]);
      await queryClient.invalidateQueries({ queryKey: ["live-shares"] });
    } catch (caught) {
      setError(caught instanceof LocationRequestError ? locationFailureMessage(caught.code) : t("live.failed"));
    } finally {
      setBusy(false);
    }
  }, [identity, viewers, busy, ttlMinutes, label, queryClient, t]);

  const stop = useCallback(async () => {
    if (!sharingId) return;
    try {
      await revokeLiveShare(sharingId);
    } catch {
      /* 이미 끝난 공유도 중지로 처리한다. */
    }
    setSharingId(null);
    setPushedAt(null);
    await queryClient.invalidateQueries({ queryKey: ["live-shares"] });
  }, [sharingId, queryClient]);

  const copyLink = useCallback(async () => {
    if (!decrypted) return;
    try {
      await navigator.clipboard.writeText(locationMapLink(decrypted));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setError(t("live.failed"));
    }
  }, [decrypted, t]);

  const ownerShare = shares.find((item) => item.isOwner) ?? null;
  const sharing = sharingId !== null && ownerShare?.id === sharingId;

  function toggleViewer(userId: string): void {
    setViewers((current) =>
      current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId],
    );
  }

  return (
    <div
      className="mx-auto min-h-dvh w-full max-w-4xl space-y-4 overflow-y-auto bg-zinc-50 p-4"
      data-testid="live-location-page"
    >
      {focusedMode ? (
        <div className="flex items-start gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navigate(-1)}
            aria-label={t("chat.back")}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-semibold text-zinc-900">
              {share?.ownerUsername ?? t("live.title")}
            </h1>
            <p className="text-xs leading-relaxed text-zinc-500">{t("live.viewerNote")}</p>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-100 text-accent-700">
            <Radio className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-zinc-900">{t("live.title")}</h1>
            <p className="text-xs leading-relaxed text-zinc-500">{t("live.foregroundNote")}</p>
          </div>
        </div>
      )}

      {error ? (
        <div className="space-y-1.5">
          <p data-testid="live-error" className="text-sm text-red-600">
            {error}
          </p>
          {native ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void openLocationSettings()}
            >
              {t("live.openSettings")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {!focusedMode ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-sm font-semibold text-zinc-900">{t("live.new")}</h2>
        <div>
          <Label>{t("live.viewers")}</Label>
          {contacts.length === 0 ? (
            <p className="text-xs text-zinc-500">{t("live.viewersEmpty")}</p>
          ) : (
            <div className="mt-1 flex flex-wrap gap-1.5" data-testid="live-viewers">
              {contacts.map((contact) => {
                const on = viewers.includes(contact.id);
                return (
                  <button
                    key={contact.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleViewer(contact.id)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-xs transition",
                      on
                        ? "border-accent-500 bg-accent-500/15 text-accent-800"
                        : "border-zinc-200 text-zinc-600 hover:border-zinc-300",
                    )}
                  >
                    {contact.username}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor="live-ttl">{t("live.ttl")}</Label>
            <select
              id="live-ttl"
              value={ttlMinutes}
              onChange={(event) => setTtlMinutes(Number(event.target.value))}
              className="mt-1 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-sm"
            >
              {TTL_OPTIONS.map((value) => (
                <option key={value} value={value}>
                  {t(`live.ttl${value}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0 flex-1">
            <Label htmlFor="live-label">{t("live.label")}</Label>
            <Input
              id="live-label"
              value={label}
              maxLength={40}
              onChange={(event) => setLabel(event.target.value)}
            />
          </div>
        </div>
        {canBackground ? (
          <label className="flex items-start gap-2 text-xs text-zinc-600">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-current"
              checked={background}
              onChange={(event) => setBackground(event.target.checked)}
              data-testid="live-background"
            />
            <span>
              <span className="font-medium text-zinc-800">{t("live.background")}</span>
              <br />
              {t("live.backgroundNote")}
            </span>
          </label>
        ) : null}
        <div className="flex justify-end">
          <Button
            type="button"
            data-testid="live-start"
            disabled={busy || viewers.length === 0}
            onClick={() => void start()}
          >
            {busy ? <Spinner /> : <Share2 className="h-4 w-4" aria-hidden />}
            {busy ? t("live.starting") : t("live.start")}
          </Button>
        </div>
      </Card>
      ) : null}

      <div className={cn("grid gap-4", !focusedMode && "md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]")}>
        {!focusedMode ? (
          <Card className="space-y-2 p-3">
            <h2 className="text-sm font-semibold text-zinc-900">{t("live.active")}</h2>
            {shares.length === 0 ? (
              <p className="text-xs text-zinc-500">{t("live.empty")}</p>
            ) : (
              shares.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={cn(
                    "w-full rounded-lg border p-2 text-left transition",
                    item.id === selectedId
                      ? "border-accent-400 bg-accent-500/10"
                      : "border-zinc-200 hover:border-zinc-300",
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-zinc-900">
                      {item.label?.trim() || item.ownerUsername}
                    </span>
                    {item.isOwner ? (
                      <span className="shrink-0 rounded-full bg-accent-500/15 px-1.5 py-0.5 text-[10px] text-accent-800">
                        {t("live.active")}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-500">
                    <span>{t("live.viewerCount", { count: item.viewerCount })}</span>
                    <span aria-hidden>·</span>
                    <span>{formatRemaining(item.expiresAt, locale)}</span>
                  </span>
                  {item.lastPointAt ? (
                    <span className="mt-0.5 block text-[11px] text-zinc-500">
                      {t("live.lastConfirmed")} ·{" "}
                      {formatRelativeTime(item.lastPointAt, Date.now(), locale)}
                    </span>
                  ) : null}
                </button>
              ))
            )}
          </Card>
        ) : null}


        <Card className="space-y-3 p-4">
          {share ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="truncate text-sm font-semibold text-zinc-900">
                    {share.label?.trim() || share.ownerUsername}
                  </h2>
                  <p className="text-[11px] text-zinc-500">
                    {share.ownerUsername} · {formatRemaining(share.expiresAt, locale)}
                  </p>
                </div>
                {sharing && ownerShare?.id === sharingId ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => void stop()}>
                    <Square className="h-3.5 w-3.5" aria-hidden /> {t("live.stop")}
                  </Button>
                ) : null}
              </div>

              {sharing && myLocation ? (
                <div className="rounded-xl border border-accent-300 bg-accent-500/10 p-3">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-accent-800">
                    <Radio className="h-3.5 w-3.5" aria-hidden /> {t("live.locating")}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-700">
                    {formatCoordinates(myLocation)} · {formatAccuracy(myLocation.accuracy)}
                  </p>
                  {myAddress ? (
                    <p
                      className="mt-1 text-xs font-medium text-accent-800"
                      data-testid="live-my-address"
                    >
                      {myAddress}
                    </p>
                  ) : null}
                  {pushedAt ? (
                    <p className="text-[11px] text-zinc-500">
                      {t("live.updated", { time: formatRelativeTime(pushedAt, Date.now(), locale) })}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {decrypted ? (
                <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3">
                  <StaticMapPreview
                    lat={decrypted.lat}
                    lng={decrypted.lng}
                    tileUrl={mapTileUrl}
                    href={locationMapLink(decrypted)}
                    className="mb-3"
                  />
                  <div className="flex items-start gap-2">
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent-700" aria-hidden />
                    <div className="min-w-0">
                      <p className="font-mono text-sm text-zinc-800" data-testid="live-coordinates">
                        {formatCoordinates(decrypted)}
                      </p>
                      {receivedAddress ? (
                        <p
                          className="mt-1 text-sm font-medium text-zinc-900"
                          data-testid="live-address"
                        >
                          {receivedAddress}
                        </p>
                      ) : null}
                      <p className="text-[11px] text-zinc-500">
                        {receivedFresh ? t("live.liveNow") : t("live.lastConfirmed")} ·{" "}
                        {formatAccuracy(decrypted.accuracy)} ·{" "}
                        {formatRelativeTime(decrypted.at, Date.now(), locale)}
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <a
                      href={locationMapLink(decrypted)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 underline underline-offset-2"
                    >
                      {t("live.openMap")} <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                    <button
                      type="button"
                      onClick={() => void copyLink()}
                      className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 underline underline-offset-2"
                    >
                      <Copy className="h-3 w-3" aria-hidden />
                      {copied ? t("live.copied") : t("live.copyLink")}
                    </button>
                  </div>
                  <p className="mt-2 text-[10px] leading-relaxed text-zinc-400">
                    {t("live.addressNote")}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-zinc-500">{t("live.noPoints")}</p>
              )}

              {detailQuery.data ? (
                <p className="flex items-center gap-1 text-[11px] text-zinc-400">
                  <Clock className="h-3 w-3" aria-hidden />
                  {detailQuery.data.viewers.map((member) => member.username).join(", ")}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-zinc-500">
              {focusedMode ? t("live.shareUnavailable") : t("live.empty")}
            </p>
          )}
        </Card>
      </div>

      {!focusedMode ? (
        <Card className="space-y-2 p-4">
          <h2 className="text-sm font-semibold text-zinc-900">{t("live.osTitle")}</h2>
          <p className="text-xs leading-relaxed text-zinc-500">{t("live.osNote")}</p>
          <div className="flex flex-wrap gap-2">
            <a
              href="https://www.google.com/maps"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:border-zinc-300"
            >
              {t("live.osMaps")} <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
            <a
              href="https://support.apple.com/guide/icloud/share-your-location-mm54b0b3d0/icloud"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:border-zinc-300"
            >
              {t("live.osApple")} <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
          </div>
        </Card>
      ) : null}
    </div>
  );
}

