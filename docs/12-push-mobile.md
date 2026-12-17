# 푸시 알림·PWA

웹 클라이언트에 **Web Push**와 설치형 PWA를 추가했다. 서버는 메시지 내용을 모르는 채 **일반 알림 문구와 대화 ID만** 전송한다.

## 1. 구성

| 구성 | 내용 |
|---|---|
| 서버 | `push_subscriptions` 테이블, VAPID ES256 JWT, RFC 8291(aes128gcm) 암호화, `fetch`로 푸시 서비스 호출 |
| 클라이언트 | 서비스 워커(`/sw.js`), `PushManager` 구독, 기기 관리의 **알림** 카드 |
| PWA | `manifest.webmanifest`, SVG 아이콘, standalone 표시 |
| 트리거 | 새 메시지 저장 직후 참여자들의 구독으로 비동기 전송(발신 기기 제외) |

## 2. VAPID

```bash
pnpm push:keys
# VAPID_PUBLIC_KEY=...
# VAPID_PRIVATE_KEY=...
# VAPID_SUBJECT=mailto:you@example.com
```

- 공개키: uncompressed P-256 65바이트 base64url
- 개인키: 32바이트 base64url. **환경변수에만** 보관한다.
- 서버는 공개/개인 키가 실제 같은 키 쌍인지 시작 시 검증한다.
- 키를 한 번 정하면 유지한다. 교체하면 기존 구독이 무효화될 수 있어 사용자가 다시 알림을 켜야 한다.
- VAPID JWT는 audience(푸시 서비스 origin)별로 12시간 캐시한다.

## 3. 구독 API

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/push/public-key` | VAPID 공개키(세션 필요). 미설정 시 503 |
| POST | `/api/push/subscriptions` | `{endpoint, keys:{p256dh, auth}}` 저장/갱신 |
| DELETE | `/api/push/subscriptions` | `{endpoint}` 구독 삭제 |

- endpoint는 HTTPS(로컬 테스트는 localhost HTTP 허용), p256dh 65바이트, auth 16바이트를 검증한다.
- SSRF 방지를 위해 **FCM·Mozilla autopush·Apple·WNS 호스트만** 허용하고, 푸시 요청은 리다이렉트를 거부한다.
- endpoint는 unique. 같은 브라우저에서 다른 계정으로 로그인하면 최신 사용자/기기로 갱신된다.
- 로그아웃 시 **서버의 구독 행만** 삭제한다(로그아웃 상태에서 알림이 가지 않게). 브라우저 구독·알림 권한은 남으므로 재로그인하면 자동으로 다시 등록된다. 기기 폐기·계정 삭제 시에도 삭제한다.
- 푸시가 설정되지 않은 서버에서는 `PUSH_DISABLED`(503)를 반환하고 UI는 “서버에서 설정되지 않음”을 표시한다.

## 4. 알림 payload

```json
{
  "type": "message",
  "title": "OneMoments",
  "body": "새 메시지가 도착했습니다.",
  "conversationId": "...",
  "messageId": "...",
  "tag": "onemoments-<conversationId>"
}
```

- **메시지 내용·발신자·파일 이름/MIME은 포함하지 않는다.**
- 클릭하면 `/c/<conversationId>`를 열고, 앱이 서버에서 암호문을 받아 복호화한다.
- 같은 대화의 알림은 `tag`로 교체된다.
- TTL 기본 3600초. 푸시 서비스가 404/410을 주면 구독을 삭제하고, 그 외 실패는 `failure_count`만 증가시킨다.

### 통화 알림 payload (수신·부재중·종료)

```json
{
  "type": "call",
  "kind": "incoming",
  "title": "OneMoments",
  "body": "음성 통화가 걸려왔습니다.",
  "conversationId": "...",
  "callId": "...",
  "media": "audio",
  "url": "/c/<conversationId>?call=<callId>",
  "tag": "onemoments-call-<conversationId>"
}
```

| `kind` | 언제 | 알림 동작 |
|---|---|---|
| `incoming` | 발신자가 고른 **오프라인 브라우저 기기**에 벨 — `urgency: high`, TTL=링 타임아웃+5초, 10초 스로틀 | `requireInteraction` + 진동, 클릭 시 `/c/<id>?call=<callId>` 로 이동 → WS 재연결 후 5초 재초대 |
| `missed` | 응답 전 종료(취소·타임아웃) — **오프라인 기기** 구독 전체 | 같은 `tag` 로 "부재중 …" 알림으로 교체 |
| `ended` | 거절 · 다른 기기에서 수락 · 종료 — **대상 기기** 구독 | 같은 `tag` 로 조용히 교체("통화가 종료되었습니다." / "다른 기기에서 통화를 받았습니다.") |

- 벨은 **발신자가 고른 기기에만** 간다: 온라인이면 WS 즉시, 오프라인 네이티브면 FCM, 오프라인 브라우저(로그인 + 알림 켜짐 = Web Push 구독 있음)면 이 Web Push.
- 같은 브라우저 탭이 살아 있지만 **화면이 뒤에 있으면**(`document.hidden`) 서버 푸시 없이도 페이지가 서비스 워커로 같은 `tag` 의 시스템 알림을 직접 띄운다.
- 통화 푸시에도 대화 ID·callId·미디어·일반 문구만 담는다(발신자·SDP·내용 없음).
- **네이티브 앱(Android)** 은 Web Push 대신 **FCM data 메시지**로 통화/부재중/새 메시지 알림을 받는다(`docs/41-native-wrapper.md` 의 "네이티브 푸시(FCM)" 절). 새 메시지 FCM 은 앱을 보고 있지 않은(오프라인) 기기로만 가고, 발신 기기·음소거 참여자는 제외한다.

## 5. 클라이언트

- **알림은 기본 켜짐**이다(`client/src/lib/push.ts` `initAutoPush`, 로그인 후 `RealtimeLayout` 에서 시작).
  - 권한이 이미 `granted` 면 로그인·포그라운드 복귀 시 **자동으로 구독을 복구**해 서버에 등록한다(멱등 upsert).
  - 권한이 아직 `default` 면 **첫 사용자 제스처(pointerdown/click/keydown/touchstart)에서 한 번** 권한을 요청하고,
    허용되면 바로 구독한다(브라우저가 제스처 밖 권한 요청을 막기 때문). 같은 탭 세션에서 두 번 묻지 않는다(`sessionStorage`).
  - `denied`·미지원 브라우저·네이티브 앱(FCM 사용)·서버 VAPID 미설정(503)에서는 조용히 아무 것도 하지 않는다.
- **끄는 경로는 하나뿐이다**: 기기 관리 → **알림** 카드의 `알림 끄기`. 이때만 브라우저 구독을 해제하고
  `localStorage`(`onemoments.pushOptOut`)에 기록해 **자동 켜짐이 되돌리지 않는다**(다시 `알림 켜기` 를 누르면 해제).
- **로그아웃·세션 만료는 알림을 끄지 않는다**: 서버가 구독 행만 지우고 브라우저 구독·권한은 유지하므로,
  다시 로그인하면 자동으로 복구된다(별도의 권한 요청 없음).
- **decoy(별칭) 로그인**은 알림을 끄는 대신 같은 브라우저 구독을 현재(decoy) 계정으로 재등록해
  실제 프로필 알림이 decoy 세션으로 새지 않게 한다.
- 서비스 워커는 알림 표시와 클릭 이동만 담당하며 앱 자산을 캐시하지 않는다(오프라인 캐시는 후속).

## 6. PWA·모바일

- `manifest.webmanifest` + `display: standalone` + **PNG 192/512·Apple 180 아이콘**으로 홈 화면 설치를 지원한다.
- 서비스 워커가 정적 앱 셸(`/`, `/assets/*`, 아이콘·매니페스트)을 캐시한다. API·첨부 암호문은 캐시하지 않는다.
- iOS Safari는 **홈 화면에 추가한 PWA에서만** Web Push를 지원한다. 일반 탭에서는 알림을 켤 수 없다.
- Android Chrome은 일반 탭에서도 Web Push를 지원한다.
- 현재 아이콘은 PNG 192/512·Apple 180을 생성해 포함한다(`pnpm icons:pwa`). 스토어용 추가 사이즈는 후속.
- **네이티브 앱은 현재 범위 외**다. 웹/PWA를 기준으로 운영하며, 필요해질 때 `docs/16-native-app.md`의 결정 게이트를 검토한다.

## 7. 오프라인 앱 셸

- `client/public/sw.js`의 `CACHE_NAME`은 `onemoments-static-v3`.
- 설치 시 앱 셸·아이콘과 `index.html`의 `/assets/*` 해시 자산을 캐시한다. API·첨부는 캐시하지 않는다.
- 캐시 무효화가 필요하면 `CACHE_NAME`을 올린다.
- E2E: 캐시 이름/`/`/`/assets/*`와 오프라인 새로고침 앱 셸을 검증한다.

## 8. 운영

- HTTPS 필수(서비스 워커·Push API). 리버스 프록시에서 TLS 종료.
- VAPID 키는 Coolify 환경변수로 주입한다. 없으면 푸시만 비활성화되고 나머지는 동작한다.
- 푸시 서비스 장애는 메시지 전달에 영향을 주지 않는다(비동기, 실패 로그만).
- 엔드포인트 원문은 로그에 남기지 않는다(구독 ID만).
- 서버가 허용 목록에 없는 자체 푸시 서버로 보내지는 않는다. 자체 푸시 인프라를 쓰려면 허용 목록을 확장해야 한다.
- 사용자별 대화 음소거는 지원한다. 전체 방해 금지 시간대·세부 알림 종류 설정과 **알림 미리보기 문구 세분화는 제품 범위에서 제외**(사용자 결정). 푸시·알림 문구는 지금처럼 내용을 포함하지 않는 고정 문구를 유지한다.

## 9. 검증

- 서버 단위: RFC 8291 암복호화 왕복, VAPID ES256 서명 검증, mock 푸시 엔드포인트로 실제 POST·payload 확인,
  메시지 알림 payload에 평문 없음, 구독 저장/삭제, VAPID 미설정 503
- 클라이언트 빌드: 서비스 워커·매니페스트가 `dist`에 포함되고 PWA 링크가 주입됨
- 브라우저 E2E는 실제 푸시 서비스(FCM 등) 의존성 때문에 제외한다. HTTPS 환경에서 수동 확인 절차:
  1. `pnpm push:keys`로 키 설정 후 서버 기동
  2. 기기 관리 → 알림 켜기 → 권한 허용
  3. 다른 계정에서 메시지 전송 → 알림 표시 → 클릭 시 해당 대화 열림
