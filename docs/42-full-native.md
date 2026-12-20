# 완전 네이티브 전환 설계

상태: 2.8에서 위치 서비스 foreground 즉시 시작과 앱 재실행 시 서비스 복구를 보강. one/ssuhan/two 상호 통화, 위치 경로·거리, FCM 설정 완료

목표: WebView/Chat 없이 Android 네이티브로 **백그라운드 위치 공유**와 **음성 통화 수신·수락·거절**을 제공한다.

## 1. 확정 사항

- 채팅 UI/웹 채팅은 네이티브 앱에서 제거한다.
- 위치는 `one ↔ ssuhan` 상호 자동 공유, TTL 24시간, 만료 전 자동 갱신.
- 통화는 **음성**만 네이티브로 구현한다. 영상 통화는 후속 범위다.
- 계산기 셸과 계정 선택 트리거(`sin`/`cos` + 계정 코드)는 유지한다.
- 기존 앱은 네이티브 단계가 검증될 때까지 유지하고, 마지막 단계에서 WebView/Capacitor를 제거한다.

## 2. 현재 구성 (2.1)

Android 앱은 WebView/Capacitor 없이 동작한다.

- **인증/세션**: 네이티브 OkHttp + 쿠키/CSRF, BouncyCastle X25519/Ed25519, prekey 등록
- **위치 송신**: 네이티브 Foreground Service가 live share 생성 → 시청자 기기 봉투로 좌표 암호화 → POST
- **위치 수신**: osmdroid MapView + 네이티브 복호화. 계산기 숫자 표시를 길게 누르면 열린다.
- **통화 대기**: 위치 서비스가 `/ws` WebSocket을 유지하고 `call.invite` 수신
- **통화 미디어**: 네이티브 WebRTC 오디오, CallStyle 알림, full-screen 수락/거절, 통화 중 제어 화면
- **FCM**: `google-services.json`과 서버 `FCM_SERVICE_ACCOUNT` 설정 완료. 토큰 발급/등록 검증 단계
- **제거됨**: `MainActivity`, Capacitor 플러그인, WebView assets, Cordova 설정

남은 제약은 **FCM 설정 파일**, **실제 계정 E2E 검증**이다.

## 3. 목표 모듈 구조

```text
app/
  ui/            계산기 셸, 로그인, 최소 통화 화면, 권한/설정
  service/       Foreground Service, BootReceiver, 알림
  call/          FCM/WS 시그널링, CallStyle, WebRTC 오디오
core/
  auth/          로그인, 세션/CSRF, 기기 등록, 토큰 저장
  crypto/        X25519/Ed25519, prekey, E2E 봉투, 위치 암호화
  net/           OkHttp, WebSocket, 재시도/백오프
  data/          EncryptedSharedPreferences/Keystore, Room(선택)
```

- UI는 계산기 셸과 계정 선택만 담당한다.
- 서비스는 UI가 없어도 독립적으로 위치/통화 대기를 유지한다.
- WebView, Capacitor, 웹 번들은 최종 산출물에서 제거한다.

## 4. 인증·키

1. 계산기에서 `sin`/`cos` + 계정 코드를 입력한다.
2. 네이티브 로그인 화면에서 3번째 칸 비밀번호를 받는다.
3. 기기 IK/SPK/OPK를 생성하고 서버에 등록한다.
4. 세션 쿠키와 CSRF를 네이티브 저장소에 보관한다.
5. E2E 개인키는 Android Keystore로 보호한다.
6. 세션 만료/기기 폐기 시 재로그인 알림을 띄운다.

## 5. 위치 흐름

1. Foreground Service 시작(부팅/로그인 후).
2. `one ↔ ssuhan` 공유 세션을 생성하거나 기존 24시간 공유를 재사용한다.
3. FusedLocationProvider로 위치를 수집한다(간격/거리 필터).
4. 시청자 기기의 공개키 봉투로 좌표를 암호화한다.
5. 30초 간격으로 전송하고, 만료 전 자동 갱신한다.
6. 네트워크/세션 실패는 지수 백오프로 재시도한다.
7. 서비스 알림은 중립 문구로 유지한다(Android 필수).

## 6. 통화 흐름 (2.0 구현)

1. 위치 Foreground Service 가 세션 쿠키로 `/ws` WebSocket 을 유지하고 `call.invite` 를 받는다.
2. `CallStyle` 수신 알림과 **루프 벨소리·진동**을 표시한다. 알림에는 발신자 계정명과
   수신/통화 상태만 넣고 메시지 내용·대화 정보는 넣지 않는다.
3. `받기` → `NativeCallService`(microphone FGS) 시작 → `call.accept` 전송 → 네이티브 WebRTC 오디오.
4. **발신**: 계산기 `=` 키를 길게 누르면 `one`/`ssuhan`/`two` 중 상대를 고르고,
   `NativeCallService`가 상대와의 1:1 대화를 찾거나 만든 뒤
   `call.invite` → `call.accepted` → WebRTC offer/answer/ICE 순서로 연결한다.
5. 상대의 offer/answer 에 SDP·ICE 를 주고받고, 오디오 포커스·수화부/스피커·음소거를 처리한다.
6. 통화 중 알림을 탭하면 **통화 제어 화면**(종료/음소거/스피커)이 열린다. 근접 센서로 화면을 끈다.
7. `거절`/`종료`/`취소` 는 `call.decline`/`call.end`/`call.cancel` 로 서버 call log 에 기록한다.
8. 통화가 끝나면 통화 서비스와 제어 화면만 종료되고 위치 공유 서비스는 계속 유지된다.

### 2.0 제약

- 수신 통화는 **full-screen 수락/거절 Activity + CallStyle 알림**을 함께 쓴다.
  통화 중에는 알림 탭으로 **통화 제어 Activity**(종료/음소거/스피커)를 연다.
- 알림의 발신자 표시에는 실제 계정명(`one`/`ssuhan`/`two`)을 쓰고, 이름을 알 수 없으면
  `알 수 없는 발신자`로 표시한다. 앱 라벨은 `전화`, 런처 라벨만 `계산기`다.
- 네이티브 발신은 계산기 `=` 키를 길게 눌러 시작한다.
  상대가 오프라인이면 `/api/call/targets`에서 고른 기기로 FCM을 보내 깨운다.
- 위치 뷰어는 `/api/auth/config`의 `MAP_TILE_URL`을 사용하고, 없으면 OSM 기본 타일로 대체한다.
  지도 화면은 계산기 숫자 표시를 길게 눌러 연다.
  최근 200개 포인트를 복호화해 **이동 경로(Polyline)** 를 그리고,
  경로 총 길이와 내 기기 최근 위치에서 상대까지의 거리를 표시한다.
- `two` 계정은 `tan` + 계정 코드로 로그인한다. 위치 자동 공유는 기존 one↔ssuhan 대상이며,
  two는 통화 테스트 계정으로 동작한다.
- FCM: `android/app/google-services.json`과 서버 `FCM_SERVICE_ACCOUNT`가 적용되었고,
  Firebase 토큰 발급, FCM HTTP v1 OAuth/API, 앱 프로세스 종료 상태의 data 알림 수신을 확인했다.
- 실제 로그인 세션에서 `/api/push/native` 토큰 등록을 거친 서버 발신 통화는
  `one`/`ssuhan`/`two` 비밀번호로 최종 확인해야 한다.
- 네이티브 발신은 `/api/call/targets`에서 온라인/FCM 대상 기기를 골라 `toDeviceId`를 지정한다.
  따라서 설정이 완료된 기기에서는 종료된 상대도 FCM으로 깨울 수 있다.
- 실제 계정 E2E 검증은 `one`/`ssuhan`/`two` 비밀번호가 필요하다.
- 기존 1.9 로그인 사용자는 **RECORD_AUDIO 권한이 없을 수 있다.** 로그인 화면을 다시 열어
  마이크 권한을 허용해야 통화 수락이 가능하다.

## 7. Android 제약

- 백그라운드 위치는 **Foreground Service + 상시 알림**이 필수다.
- `ACCESS_BACKGROUND_LOCATION`, `POST_NOTIFICATIONS`, `RECORD_AUDIO` 권한이 필요하다.
- Android 14+ full-screen intent는 통화 앱 요건을 확인해야 한다. 기본 정책에서 거부되면
  잠금 화면 full-screen 대신 heads-up 알림으로 표시되며, 사용자가 설정에서 허용할 수 있다.
- OEM 배터리 최적화 예외, 부팅 자동 시작, Doze 대응이 필요하다.
- 완전 무음/무표시 백그라운드는 불가능하다. 알림 문구/아이콘만 중립화한다.

## 8. 보안

- 계정 선택 코드·계정명·비밀번호를 소스에 하드코딩하지 않고 빌드 시 비공개 설정으로 주입한다.
- 현재 저장소가 공개라면 코드/계정 트리거가 노출되므로 **비공개 저장소 전환**을 권장한다.
- Keystore, 인증서 피닝, FLAG_SECURE, 로그 마스킹을 적용한다.
- 위치 좌표는 서버에 평문으로 저장하지 않는다(E2E 유지).
- APK/코드에서 비밀 코드가 추출될 수 있음을 전제로 방어한다.

## 9. 단계

1. **네이티브 인증/세션/키 저장** (기존 앱 유지, 새 `core` 패키지)
2. **네이티브 위치 서비스** + 자동 공유/갱신 + E2E 암호화
3. **네이티브 통화 시그널링/FCM/CallStyle** + WebRTC 오디오 — 2.0 구현(FCM 설정 파일만 대기)
4. **WebView/Capacitor/채팅 제거** + 부팅/배터리/권한 마감 — 2.1 완료
5. **E2E/통화/백그라운드 회귀 테스트**

예상: 인증 3~5일, 암호화 이식 1~2주, 위치 1주, 통화 2~4주, 정리/테스트 1~2주(개인 개발 기준 대략).

## 10. 리스크

- E2E 프로토콜을 조금만 다르게 구현해도 위치 복호화가 깨진다.
- WebRTC 네이티브 오디오 라우팅과 TURN/시그널링은 별도 테스트가 필요하다.
- OEM 백그라운드 종료, Doze, 배터리 최적화가 실제 신뢰성의 핵심이다.
- 웹과 네이티브를 동시에 유지하면 암호화/통화 이중 구현 비용이 발생한다.
- 서버 API/세션/키 등록 절차를 네이티브에서 정확히 맞춰야 한다.
