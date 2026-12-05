import type { CapacitorConfig } from "@capacitor/cli";

/**
 * 안드로이드 래퍼 설정.
 *
 * 이 앱은 서버(Node)가 세션 쿠키·CSRF·WS 를 모두 same-origin 으로 다루므로,
 * 네이티브 앱도 **호스팅된 웹 오리진을 그대로 로드**한다(번들 SPA 를 file:// 로 띄우면
 * `/api/*` 가 localhost 로 가고 쿠키도 공유되지 않는다).
 *
 *   CAPACITOR_SERVER_URL=https://onemoments.example.com pnpm native:sync
 *
 * 값이 없으면 `client/dist` 번들만 담는다(오프라인 셸 확인용, 로그인·API 불가).
 */
const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim();
const cleartext = Boolean(serverUrl && serverUrl.startsWith("http://"));

const config: CapacitorConfig = {
  appId: "com.onemoments.app",
  appName: "OneMoments",
  webDir: "client/dist",
  ...(serverUrl
    ? {
        server: {
          url: serverUrl,
          cleartext,
          androidScheme: "https",
        },
      }
    : {}),
  plugins: {
    // 백그라운드 위치는 포그라운드 서비스 알림과 함께 동작한다(플러그인 옵션으로 문구 지정).
    BackgroundGeolocation: {},
  },
};

export default config;
