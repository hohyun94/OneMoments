# 41 · 안드로이드 래퍼 (Capacitor) + 백그라운드 위치 공유

## 목적

`40-live-location.md` 의 실시간 위치 공유는 웹에서 **화면이 켜져 있는 동안만** 갱신된다.
이 문서는 같은 기능을 화면이 꺼져 있어도 이어가기 위한 **안드로이드 래퍼**를 설명한다.

## 설치된 앱이 웹보다 추가로 지원하는 것

| 기능 | 웹/PWA | 설치된 Android 앱 |
|---|---|---|
| 실시간 위치 공유 | 화면이 켜져 있는 동안만 | **포그라운드 서비스로 화면 꺼짐·백그라운드에서도 계속**(`ACCESS_BACKGROUND_LOCATION`, 상시 알림) |
| 통화 수신(벨) | 탭이 열려 있거나, 알림을 켠 브라우저가 Web Push 로 깨어남 | 포그라운드 WS + **백그라운드/잠금에서 FCM 데이터 푸시**(높은 중요도, 전체 화면 인텐트 → 잠금 화면 수신 화면) → 탭하면 인앱 수락 화면 |
| 새 메시지 알림 | Web Push(알림을 켠 브라우저) | **FCM**(앱 미실행·백그라운드에서도 표시. 앱을 보고 있으면 WS 로 바로 표시하고 FCM 은 보내지 않음) |
| 통화 미디어(WebRTC) | 브라우저 | 동일(WebView `getUserMedia`, `RECORD_AUDIO`·`CAMERA` 권한) |
| 종단간 암호화·데이터 저장 | 동일 | 동일(서버는 내용을 보지 못함) |

알림 권한(`POST_NOTIFICATIONS`, Android 13+)은 앱 시작/복귀 시 자동으로 요청한다. 위치·카메라·마이크 권한은 해당 기능을 처음 쓸 때 요청한다.

## 왜 번들이 아니라 원격 오리진인가

이 앱은 세션 쿠키·CSRF 토큰·WebSocket 을 모두 **same-origin** 전제로 쓴다.
번들된 정적 파일을 `file://`/`capacitor://localhost` 로 띄우면 `/api/*` 요청이 앱 내부로 가고
쿠키도 서버와 공유되지 않는다. 따라서 WebView 가 **호스팅된 웹 오리진을 그대로 로드**한다.

```bash
CAPACITOR_SERVER_URL=https://onemoments.example.com pnpm native:sync
```

`CAPACITOR_SERVER_URL` 이 없으면 `client/dist` 번들만 담긴다(오프라인 셸 확인용, 로그인 불가).

## 구조

| 파일 | 역할 |
| --- | --- |
| `capacitor.config.ts` | 앱 id/이름, `webDir=client/dist`, `server.url`(env) |
| `android/` | `npx cap add android` 생성물(커밋 대상, 빌드 산출물 제외) |
| `client/src/lib/nativeLocation.ts` | 웹/네이티브 위치 추적 추상화 |
| `client/src/pages/LiveLocationPage.tsx` | "화면이 꺼져도 계속 공유" 토글(네이티브에서만 노출) |

네이티브 추적은 `@capacitor-community/background-geolocation` 을 쓴다.
`backgroundMessage` 를 지정하면 **포그라운드 서비스**(`foregroundServiceType="location"`)가
알림을 띄우고 백그라운드에서도 위치 이벤트를 JS 로 전달한다.

## 권한

1. `POST_NOTIFICATIONS` (Android 13+) — 포그라운드 서비스 알림
2. `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION` — 플러그인 매니페스트가 병합
3. `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION` — 플러그인 매니페스트가 병합
4. `ACCESS_BACKGROUND_LOCATION` — **앱 매니페스트**(`android/app/src/main/AndroidManifest.xml`)에 직접 선언

Android 11+ 는 "앱 사용 중" 위치와 "항상 허용" 을 **분리해서** 요청해야 한다.
플러그인의 `requestPermissions: true` 가 1차(사용 중) 프롬프트를 띄우고, 사용자가
"항상 허용" 을 고르지 않으면 OS 설정에서 직접 바꿔야 한다. 화면의 **앱 설정 열기**
버튼이 `BackgroundGeolocation.openSettings()` 로 그 경로를 연다.

### 백그라운드 위치 정책 메모

이 앱은 **플레이스토어에 배포하지 않고 APK 를 직접(사이드로드) 배포**한다(아래 "배포 — 사이드로드 APK" 절).
따라서 Play Console 심사·선언은 필요 없지만, 정책을 따르는 고지 방식은 그대로 유지한다.

- 앱 내 **명확한 고지**(prominent disclosure): 무엇을, 왜, 언제 수집하는지 + 명시적 동의.
  현재 고지 문구는 `/live` 화면의 토글 설명과 알림 문구(`live.background*` 키)에 있다.
- 위치 권한이 없어도 **다른 기능은 모두 동작**해야 한다(현재 그렇다).
- (참고) Play 에 제출하게 되면 "백그라운드 위치 액세스" 선언 + 데모 영상이 추가로 필요하다.

## 통화(마이크·카메라) 권한

네이티브 앱에서도 통화는 **WebView 의 `getUserMedia`** 를 쓴다. 따라서 두 가지가 모두 필요하다.

1. **매니페스트 선언**: `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `CAMERA`
   - Capacitor 9 `BridgeWebChromeClient.onPermissionRequest` 가 런타임 권한을 자동 요청하지만,
     **선언되지 않은 권한은 OS 가 즉시 거부**한다(프롬프트도 뜨지 않음).
2. **HTTPS(보안 컨텍스트)**: `CAPACITOR_SERVER_URL` 이 `http://` 면 WebView 오리진이 insecure 라
   `navigator.mediaDevices` 자체가 없다. `capacitor.config.ts` 의 `androidScheme: "https"` 는
   **번들 모드(서버 URL 없음)** 에만 적용되므로, 원격 오리진은 반드시 HTTPS 여야 한다.

증상별 확인:

| 증상 | 원인/확인 |
|---|---|
| 발신 시 "통화를 시작할 수 없습니다"·수락 실패 | 마이크 권한 거부/미선언(`RECORD_AUDIO`), HTTPS 아님 |
| 영상 통화만 실패 | `CAMERA` 미선언 또는 카메라 권한 거부 |
| 기기 관리의 **마이크 확인**이 denied | 위와 동일 |
| 앱이 백그라운드/종료 상태에서 벨이 안 울림 | 통화 시그널링은 **WebSocket** 기반 → 포그라운드에서만 수신. 부재중 알림만 Web Push |

매니페스트를 바꾼 뒤에는 `npx cap sync android` 후 APK 를 다시 빌드해야 반영된다.

## 개인정보·키 처리

- 좌표는 여전히 **암호문만** 서버로 간다(`40-live-location.md` 와 동일 봉투 경로).
- 지점마다 참여자 기기 봉투를 새로 만들기 때문에 **세션 대칭키를 Keystore 에 둘 필요가 없다**.
  기기 신원키는 WebView 의 IndexedDB(같은 오리진)에 있고, 앱을 다시 켜면 그대로 복호화된다.
- 알림 문구에는 좌표·상대 이름을 넣지 않는다("실시간 위치를 공유하고 있어요").

## 빌드

```bash
pnpm native:sync        # client 빌드 + cap sync android
pnpm native:open        # Android Studio 로 열기
pnpm native:apk         # 디버그 APK (Windows: gradlew.bat)
```

macOS/Linux 에서는 `cd android && ./gradlew assembleDebug` 를 쓴다.
로컬 개발 서버(`http://10.0.2.2:<PORT>`, 서버 `.env` 의 `PORT` — 이 저장소 기본값은 **3900**)로
붙일 때는 디버그 빌드에만 `android:usesCleartextTraffic="true"` 가 적용된다
(`android/app/src/debug/AndroidManifest.xml`). 에뮬레이터의 `10.0.2.2` 는 호스트의 `127.0.0.1` 이다.

```powershell
# 예: 로컬 서버(3900)를 바라보는 디버그 APK
$env:CAPACITOR_SERVER_URL='http://10.0.2.2:3900'; pnpm native:apk
```

### 이 PC 의 로컬 빌드 환경 (2026-12 구축, 관리자 권한 불필요)

| 구성 | 경로 / 버전 |
| --- | --- |
| JDK | `C:\H_PROJECT\tools\jdk21` — Microsoft OpenJDK **21.0.13.1** (zip 포터블) |
| Android SDK | `C:\H_PROJECT\tools\android-sdk` — platform-tools, `platforms;android-37.0`·`android-36`, `build-tools;37.0.0`·`36.0.0` |
| Gradle | wrapper **9.8.2** (자동 다운로드, `~/.gradle`) |
| AGP | **9.4.1** (`android/build.gradle`) |
| SDK 위치 | `android/local.properties` (gitignore) |

세션 환경 변수는 아래로 잡는다(이미 사용자 환경 변수로도 등록됨).

```powershell
. .\scripts\android-env.ps1
pnpm native:apk
```

빌드 산출물: `android/app/build/outputs/apk/debug/app-debug.apk` (약 5MB).

### 에뮬레이터로 실행 (2026-12 검증)

이 PC 의 AVD 는 `onemoments_api37` (pixel_7 · google_apis x86_64 · API 37) 하나다.
WHPX 가속이 동작하므로 콜드 부팅은 30초 안팎(초기 1회는 1분 안팎)이다.

```powershell
. .\scripts\android-env.ps1   # PATH 에 jdk/platform-tools/emulator 가 들어간다
# 이 PC 에서는 기본(창 모드, GPU auto)으로 26초 안에 부팅된다.
emulator -avd onemoments_api37 -no-snapshot
```

원인 추적이 필요하면 로그를 파일로 남긴다(창이 뜨지 않거나 즉시 죽을 때 유일한 단서).

```powershell
emulator -avd onemoments_api37 -no-snapshot -verbose `
  2>&1 | Tee-Object .artifacts\emulator\boot.log
```

다른 터미널에서 부팅 완료를 기다린 뒤 APK 를 설치한다.

```powershell
adb wait-for-device
adb shell getprop sys.boot_completed   # "1" 이면 부팅 완료
adb install -r android\app\build\outputs\apk\debug\app-debug.apk
adb shell am start -n com.onemoments.app/.MainActivity
```

- 창 모드에서 크래시가 나면 `-gpu swiftshader_indirect`(소프트웨어 렌더링)를 유지한다.
- 부팅 직후 프로세스가 죽으면 `%TEMP%\AndroidEmulator\emu-crash-*.db` 와 `boot.log` 를 함께 본다.
  로그 없이 실행하면(예: 출력을 버리는 방식) 원인 추적이 불가능하다.

### AGP 9 호환 패치

`@capacitor-community/background-geolocation@1.3.2` 의 `android/build.gradle` 은
레거시 DSL(`getDefaultProguardFile('proguard-android.txt')`, `lintOptions`, 자체 AGP 8.0 classpath)을
써서 AGP 9 에서 평가 단계에 실패한다. `patches/` 의 pnpm 패치로 다음을 바꿔 적용했다.

- `buildscript { classpath 'com.android.tools.build:gradle:8.0.0' }` 제거(루트 AGP 사용)
- `compileSdkVersion`/`minSdkVersion`/`targetSdkVersion` → `compileSdk`/`minSdk`/`targetSdk`
- `proguard-android.txt` → `proguard-android-optimize.txt`
- `lintOptions {}` → `lint {}`

패치를 갱신하려면:

```bash
pnpm patch @capacitor-community/background-geolocation@1.3.2
# ... 파일 수정 ...
pnpm patch-commit <출력된 임시 경로>
npx cap sync android      # capacitor.settings.gradle 의 .pnpm 경로 재생성
```

## 배포 — 사이드로드 APK (플레이스토어 미사용)

플레이스토어에 등록할 수 없는 환경을 전제로, **APK 를 서버가 직접 호스팅**하고 앱이 새 버전을 스스로 확인한다.

- **FCM 은 플레이스토어가 필요 없다.** Google Play 서비스가 있는 기기에 APK 를 직접 설치해도
  `google-services.json` 의 패키지 이름이 맞으면 FCM 토큰 발급·수신이 그대로 동작한다.
  (SHA-1 지문은 Google 로그인 같은 OAuth 기능에만 필요하다.)
- **서명 키**: 같은 키로 서명해야 기존 앱 위에 덮어쓰기(업데이트)가 된다. 한 번 만든 키를 계속 쓴다.

```bash
keytool -genkeypair -v -keystore android/keystore/onemoments-release.jks \
  -alias onemoments -keyalg RSA -keysize 2048 -validity 10000
cp android/keystore.properties.example android/keystore.properties   # storePassword/keyPassword 채운다
```

`android/keystore.properties` 와 `android/keystore/` 는 gitignore 대상이다(커밋 금지).
키 파일이 없으면 릴리스 빌드는 **디버그 키**로 서명된다(설치는 되지만 그 PC 의 디버그 키로만 업데이트 가능).

- **버전**: `android/version.properties` 의 `versionCode`(정수, 배포마다 +1) · `versionName` 을
  `android/app/build.gradle` 이 읽는다. `ANDROID_VERSION_CODE`/`ANDROID_VERSION_NAME` env 로 덮어쓸 수도 있다.
- **빌드**:

```bash
pnpm native:release      # Windows: gradlew.bat assembleRelease
# macOS/Linux: pnpm native:sync && cd android && ./gradlew assembleRelease
```

산출물: `android/app/build/outputs/apk/release/app-release.apk`

- **게시**: APK 를 서버의 배포 디렉터리(`ANDROID_APK_DIR`, Coolify 는 볼륨 `android-apk:/app/data/android`)에 복사하고
  `latest.json`(버전·크기·SHA-256·게시시각)을 갱신한다. 이전 APK 는 정리된다.

```bash
pnpm apk:publish android/app/build/outputs/apk/release/app-release.apk --notes "통화 알림 개선"
# = node scripts/android-apk-publish.mjs <apk> [--dir <dir>] [--version-code N] [--version-name X] [--notes "..."]
```

- **서버 엔드포인트(공개, 로그인 불필요)**:

| 경로 | 내용 |
|---|---|
| `GET /api/android/latest` | `{ latest: { versionCode, versionName, sizeBytes, sha256, publishedAt?, notes?, url } }` 또는 `{ latest: null }` |
| `GET /api/android/latest.apk` | APK 스트리밍(`application/vnd.android.package-archive`, `Content-Disposition: attachment`, `X-Android-SHA256`) |

  매니페스트의 `file` 은 배포 디렉터리 안의 단일 `.apk` 이름만 허용한다(경로 탈출·임의 파일 노출 차단).

- **앱 내 업데이트 확인**: 네이티브 앱이 시작·포그라운드 복귀 시(10분 스로틀) `NativePush.getAppVersion()` 의
  `versionCode` 와 `/api/android/latest` 를 비교해, 더 새로우면 하단에 **다운로드 배너**(`AndroidUpdateBanner`)를 띄운다.
  "다운로드" 는 `NativePush.openExternalUrl` 로 시스템 브라우저에서 APK 를 받고, OS 설치 화면에서 업데이트한다
  (브라우저에 "출처를 알 수 없는 앱 설치" 허용이 필요할 수 있다).
- **설치 경로(사이트 안에서 다운로드)**:
  1. **로그인 전 화면** 하단 `Android 앱 다운로드 (vX)` 링크(`AndroidDownloadLink`) — 새 폰에서 사이트를 처음 열었을 때
  2. 로그인 후 **기기 관리 → Android 앱** 카드(`AndroidAppDownloadCard`)의 **APK 다운로드**
  3. 이미 설치한 앱은 **업데이트 배너**(아래 업데이트 확인)
- **설치 절차(안드로이드)**: 사이트(HTTPS) 접속 → 다운로드 → 브라우저의 "출처를 알 수 없는 앱 설치" 허용 → 내려받은 APK 열기 → 설치.
  Play Protect 가 "알 수 없는 앱" 경고를 띄우면 "무시하고 설치". 앱을 열면 사이트가 로드되고 로그인하면 FCM 토큰이 등록된다.
  업데이트는 **같은 서명 키**로 서명돼야 기존 앱 위에 덮어쓸 수 있다.
- 앱 버전/외부 열기 플러그인 메서드는 `NativePushPlugin` 에 있다(`getAppVersion`, `openExternalUrl`).
| `scripts/android-apk-publish.mjs` | APK 복사 + SHA-256 + `latest.json` 갱신, 이전 APK 정리 |
| `src/services/androidApp.ts` · `src/routes/androidApp.ts` | 매니페스트 검증(경로 탈출 차단)과 공개 배포 엔드포인트 |
| `client/src/lib/appUpdate.ts` · `components/AndroidUpdateBanner.tsx` · `components/AndroidAppDownloadCard.tsx` · `components/AndroidDownloadLink.tsx` | 네이티브 업데이트 배너 · 기기 관리의 Android 앱 카드 · 로그인 화면 공개 다운로드 링크 |
| `android/app/build.gradle` · `android/version.properties` · `android/keystore.properties.example` | 버전 주입·릴리스 서명(키 없으면 디버그 서명) |

- **Obtainium/Firebase App Distribution** 같은 배포 도구도 같은 APK 를 쓸 수 있지만, 기본 경로는 위 자체 호스팅이다.

## 네이티브 푸시(FCM) — 백그라운드/잠금에서 통화 수신

웹뷰는 Web Push 를 받지 못하므로, 네이티브 앱은 **FCM** 으로 통화/부재중 알림을 받는다.

### 설정 (사용자 준비물)

1. Firebase 프로젝트 → Android 앱(`com.onemoments.app`) 등록 → **`google-services.json`** 을 `android/app/` 에 둔다.
   - 파일이 없으면 `android/app/build.gradle` 이 google-services 플러그인을 건너뛰고, 앱은 FCM 없이 동작한다.
2. Firebase 서비스 계정 키(JSON)를 서버 env **`FCM_SERVICE_ACCOUNT`** 로 넣는다(키는 env 에만, 로그/DB 금지).
   - `FCM_TOKEN_URL`·`FCM_API_BASE_URL` 은 기본값(Google)이며 테스트에서 로컬 스텁으로 바꾼다.
3. 앱을 다시 빌드한다: `npx cap sync android` → APK.

### 동작

| 단계 | 내용 |
|---|---|
| 토큰 등록 | 앱이 시작/포그라운드 복귀 시 `NativePush.getToken()` → `POST /api/push/native {token, platform:"android"}` (세션+CSRF). 5분 스로틀 |
| 통화 대상 | `GET /api/call/targets` 는 상대의 **온라인(WS)** 기기 + **FCM 토큰이 있는 기기** + **Web Push 구독이 있는 기기**를 반환(`online`, `nativePush`, `webPush` 표시). 발신자가 하나를 고른다 |
| 오프라인 대상 초대 | 서버가 대상 기기 토큰으로 **data 메시지**(`type:"call", kind:"incoming", conversationId, callId, media`, 우선순위 HIGH, TTL=링+5초) 발송(10초 스로틀) |
| 알림 | `OneMomentsMessagingService` 가 채널 `onemoments_call`(높은 중요도·벨소리·진동)로 로컬 알림 + **full-screen intent**. 탭하면 `/c/<id>?call=<callId>` 로 이동 |
| 새 메시지 알림 | 응답을 막지 않는 data 메시지(`type:"message", conversationId, messageId`, TTL=1시간)를 **오프라인(WS 미연결) 네이티브 기기** 토큰에 발송. 발신 기기·온라인 기기·음소거 참여자는 제외. 앱은 채널 `onemoments_messages` 로 알림(같은 대화는 같은 `tag` 로 교체) → 탭하면 `/c/<id>` |
| 수락 | 앱이 열리며 WS 재연결 → 발신자의 **5초 재초대**가 WS 로 도착 → 인앱 수신 화면에서 수락 → WebRTC 연결 |
| 부재중/종료 | 대상이 오프라인이면 `kind:"missed"`(부재중) / `kind:"ended"`(다른 기기 수락·거절, 알림 제거) FCM |
| 정리 | 로그아웃(`/api/auth/logout`)·`DELETE /api/push/native`·기기 폐기·계정 삭제 시 토큰 삭제. `UNREGISTERED` 응답이면 서버가 자동 삭제 |

### 코드

| 위치 | 역할 |
|---|---|
| `src/push/fcm.ts` | 서비스 계정 RS256 JWT → OAuth2 토큰 캐시 → HTTP v1 `messages:send`(data 전용, high, TTL) |
| `src/services/nativePush.ts` | 토큰 저장/조회/정리, 수신·부재중·종료·새 메시지 data 메시지, 발송 실패/해지 처리 |
| `src/routes/push.ts` | `POST/DELETE /api/push/native` |
| `src/routes/calls.ts` | `/api/call/targets` 에 `online`·`nativePush`·`webPush` 포함 |
| `src/realtime/ws.ts` | 오프라인 대상 초대 시 FCM·Web Push 발송, 수락/거절/종료 시 상태 FCM·Web Push |
| `android/.../NativePushPlugin.java` | FCM 토큰 조회, `POST_NOTIFICATIONS` 런타임 요청 |
| `android/.../OneMomentsMessagingService.java` | data 메시지 → 로컬 통화/부재중/메시지 알림, `ended` 시 알림 제거 |
| `android/.../MainActivity.java` | 알림 탭 딥링크(`/c/<id>?call=<callId>`) 로드 |
| `client/src/lib/nativePush.ts` | Capacitor 플러그인 호출 + 서버 등록(`RealtimeLayout` 에서 실행) |

### 한계

- **통화 수락/거절을 알림에서 직접** 하지는 못한다(탭 → 앱의 수신 화면에서 수락: 1탭). 네이티브 WS 클라이언트가 없기 때문이며, 필요하면 브리지 플러그인으로 확장한다.
- Android 14+ 의 `USE_FULL_SCREEN_INTENT` 는 통화/알람 앱만 허용된다. 미허용이어도 **heads-up 알림**으로 대체된다.
- Doze/OEM 배터리 최적화가 강하면 FCM 지연이 생길 수 있다(고우선순위 메시지로 최소화).
- **메시지 알림은 아직 FCM 으로 보내지 않는다**(통화 관련만). 확장 시 같은 경로로 `type:"message"` 를 추가한다.
- iOS 는 별도 래퍼 + APNs(PushKit/CallKit)가 필요하다(범위 외).

## 제한

- 사용자가 앱을 **강제 종료**하면 추적이 멈춘다(포그라운드 서비스도 함께 종료).
  부팅/재시작 시 자동 재개는 아직 없다.
- **Android 13+ 알림 권한은 아직 요청하지 않는다.** 플러그인(`1.3.2`)은 알림 채널만 만들고
  `POST_NOTIFICATIONS` 런타임 권한은 요청하지 않으므로, OS 설정에서 허용하기 전까지
  포그라운드 서비스 알림이 **보이지 않는다**(위치 갱신·서비스 자체는 계속 동작).
  다음 단계: `@capacitor/local-notifications` 로 권한을 요청하거나 플러그인의 요청 코드를 추가한다.
- iOS 는 이 문서 범위가 아니다(`@capacitor/geolocation` 는 백그라운드 미지원,
  CoreLocation 의 "Always" 권한 설계가 별도로 필요).
- 푸시: 통화 수신/부재중은 **FCM**(위 "네이티브 푸시(FCM)" 절), 일반 메시지는 브라우저 Web Push 를 쓴다.
