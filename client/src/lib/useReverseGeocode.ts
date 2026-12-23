import { useEffect, useState } from "react";

import { reverseGeocode } from "./reverseGeocode.ts";

/**
 * 좌표가 바뀔 때만 브라우저에서 역지오코딩한다(서버에는 좌표를 보내지 않는다).
 * 같은 좌표는 reverseGeocode 내부 캐시/호출 제한을 공유한다.
 */
export function useReverseGeocode(
  lat: number | undefined,
  lng: number | undefined,
  locale: string,
): string | null {
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    if (lat === undefined || lng === undefined) {
      setAddress(null);
      return;
    }
    const controller = new AbortController();
    setAddress(null);
    void reverseGeocode(lat, lng, { locale, signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) setAddress(value);
    });
    return () => controller.abort();
  }, [lat, lng, locale]);
  return address;
}
