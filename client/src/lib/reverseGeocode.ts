
/**
 * 좌표를 주소로 바꾸는 역지오코딩.
 *
 * 서버는 좌표를 복호화하지 않으므로 **브라우저에서만** 실행한다. 좌표는 OpenStreetMap
 * Nominatim 으로 전송되므로, 이 기능을 쓰면 위치가 해당 서비스에 노출된다. 실패하면
 * 호출측이 기존 좌표를 그대로 표시한다.
 */
export const NOMINATIM_REVERSE_URL =
  "https://nominatim.openstreetmap.org/reverse";

const CACHE_LIMIT = 100;
const MIN_REQUEST_INTERVAL_MS = 1_050;
const addressCache = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | null>>();
let nextRequestAt = 0;

/** Nominatim 응답에서 사람이 읽을 수 있는 주소만 뽑는다. */
export function formatReverseGeocode(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { address?: unknown; display_name?: unknown };
  const address =
    value.address && typeof value.address === "object"
      ? (value.address as Record<string, unknown>)
      : {};
  const keys = [
    "city",
    "province",
    "state",
    "region",
    "county",
    "borough",
    "district",
    "city_district",
    "suburb",
    "neighbourhood",
    "quarter",
    "village",
    "road",
    "house_number",
  ];
  const parts: string[] = [];
  for (const key of keys) {
    const item = address[key];
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed && !parts.includes(trimmed)) parts.push(trimmed);
  }
  if (parts.length > 0) return parts.join(" ").slice(0, 160);
  if (typeof value.display_name !== "string") return null;
  const fallback = value.display_name
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 4)
    .join(" ");
  return fallback.slice(0, 160) || null;
}

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

async function waitForRateLimit(signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, nextRequestAt - now);
  nextRequestAt = Math.max(now, nextRequestAt) + MIN_REQUEST_INTERVAL_MS;
  await sleep(wait, signal);
}

function remember(key: string, value: string | null): void {
  addressCache.set(key, value);
  if (addressCache.size > CACHE_LIMIT) {
    const oldest = addressCache.keys().next().value;
    if (oldest) addressCache.delete(oldest);
  }
}

/**
 * 성공한 주소는 캐시하고, 같은 좌표의 동시 요청은 하나로 합친다.
 * 네트워크/API 실패는 null 로 반환해 화면이 좌표 fallback 을 유지하게 한다.
 */
export async function reverseGeocode(
  lat: number,
  lng: number,
  options: { locale?: string; signal?: AbortSignal; fetcher?: typeof fetch } = {},
): Promise<string | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const key = cacheKey(lat, lng);
  if (addressCache.has(key)) return addressCache.get(key) ?? null;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const task = (async () => {
    await waitForRateLimit(options.signal);
    const url = new URL(NOMINATIM_REVERSE_URL);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("lat", lat.toFixed(6));
    url.searchParams.set("lon", lng.toFixed(6));
    url.searchParams.set("zoom", "18");
    url.searchParams.set("addressdetails", "1");
    url.searchParams.set("accept-language", options.locale?.startsWith("ko") ? "ko" : "en");
    const fetcher = options.fetcher ?? fetch;
    const response = await fetcher(url, {
      signal: options.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`reverse geocode HTTP ${response.status}`);
    const result = formatReverseGeocode(await response.json());
    remember(key, result);
    return result;
  })();

  inFlight.set(key, task);
  task.finally(() => inFlight.delete(key)).catch(() => undefined);
  try {
    return await task;
  } catch {
    return null;
  }
}
