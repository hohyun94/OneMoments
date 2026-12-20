import { describe, expect, it } from "vitest";

import { formatReverseGeocode } from "./reverseGeocode.ts";

describe("reverse geocode", () => {
  it("formats a Korean road address from structured Nominatim fields", () => {
    expect(
      formatReverseGeocode({
        display_name:
          "강남, 서초대로, 역삼1동, 강남구, 서울특별시, 06134, 대한민국",
        address: {
          railway: "강남",
          road: "서초대로",
          suburb: "역삼1동",
          borough: "강남구",
          city: "서울특별시",
          postcode: "06134",
          country: "대한민국",
        },
      }),
    ).toBe("서울특별시 강남구 역삼1동 서초대로");
  });

  it("deduplicates repeated address parts and falls back to display_name", () => {
    expect(
      formatReverseGeocode({
        address: { city: "서울특별시", borough: "중구", suburb: "명동" },
      }),
    ).toBe("서울특별시 중구 명동");
    expect(
      formatReverseGeocode({
        display_name: "역삼동, 강남구, 서울특별시, 대한민국",
      }),
    ).toBe("역삼동 강남구 서울특별시 대한민국");
  });

  it("returns null for missing or malformed responses", () => {
    expect(formatReverseGeocode(null)).toBeNull();
    expect(formatReverseGeocode({})).toBeNull();
    expect(formatReverseGeocode({ address: {} })).toBeNull();
  });
});
