# 40 · 실시간 위치 공유 (웹 포그라운드)

## 목적

기존 `30-location-share.md` 는 **한 번 찍은 위치**를 메시지 하나로 보낸다. 이 문서는
**일정 시간 동안 계속 갱신되는 위치**를 정해진 사람에게만 보여주는 세션 기능을 설명한다.

## 범위

- 웹(포그라운드)만 지원한다. 탭이 닫히거나 화면이 꺼지면 갱신이 멈춘다.
- 항상 켜지는 백그라운드 추적은 지원하지 않는다.
- OS 위임(Google Maps·Apple Find My 실시간 공유 링크)은 앱에서만 만들 수 있으므로,
  화면에서 해당 앱을 여는 진입점만 제공한다(링크는 사용자가 대화에 붙여넣는다).

## 프라이버시 모델

- 좌표는 **암호문 안에만** 존재한다. 서버는 위경도를 저장·조회할 수 없다.
- 위치 1건은 기존 봉투 경로(`encryptMessage`)를 그대로 쓴다.
  - `conversationId` = 공유 세션 id, `clientMessageId` = 지점 id
  - 본문은 `onemoments:location:v1:` base64(JSON) — `30-location-share.md` 와 동일 형식
- 봉투는 **참여자(소유자+시청자)의 활성 기기**에만 만들 수 있다. 서버가
  `location_points`/`location_point_keys` 저장 시 검증하며, 목록 밖 기기 봉투는 400 이다.
- 작성자는 자기 현재 기기 봉투를 반드시 포함해야 한다(`MISSING_AUTHOR_ENVELOPE`).
- 조회는 **내 기기 봉투가 있는 지점만** 돌려준다. 시청자에서 제외되면 새 지점을 읽을 수 없다.

## 스키마

| 테이블 | 역할 |
| --- | --- |
| `location_shares` | 세션(소유자, 이름, `expires_at`, `revoked_at`) |
| `location_share_viewers` | 시청자 목록(PK `share_id`+`user_id`) |
| `location_points` | 위치 1건의 암호문·논스·서명(`author_user_id`+`client_point_id` 유니크) |
| `location_point_keys` | 지점별 수신 기기 봉투(PK `point_id`+`recipient_device_id`) |

마이그레이션: `0043_lucky_texas_twister.sql`

## API

모두 세션 인증. 쓰기(POST/DELETE)는 CSRF 토큰이 필요하다.

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| POST | `/api/location-shares` | 세션 생성(`viewerUserIds`, `ttlMinutes`, `label?`) |
| GET | `/api/location-shares` | 내가 볼 수 있는 활성 세션 목록 |
| GET | `/api/location-shares/:id` | 참여자·활성 기기(봉투 생성용) |
| POST | `/api/location-shares/:id/points` | 위치 1건 전송(암호문) |
| GET | `/api/location-shares/:id/points?since=` | 내 기기 봉투가 있는 지점(최신순, 최대 200) |
| DELETE | `/api/location-shares/:id` | 공유 중지(소유자만) |

제한: 시청자 최대 20명, TTL 5분~7일, 위치 전송 120회/분(클라이언트는 30초 간격).

## 클라이언트

- `/live` 화면(`LiveLocationPage`): 대상 선택 → 시작 → `watchPosition` 추적 →
  30초마다 1건 전송. 목록은 15초 주기로 새 지점을 가져와 최신 1건을 복호화해 보여준다.
- 대화방을 열 때 **현재 위치 1회 자동 전송**은 기본 꺼짐이며, 기기 설정(Devices >
  채팅 시작 시 현재 위치)에서 명시적으로 켠 경우에만 동작한다. 위치 권한이 이미
  허용된 경우에만 일반 위치 메시지를 1회 보내고, live 공유 세션은 만들지 않는다.
- 대화 헤더에서 상대가 나에게 공유 중인 활성 세션을 `Radio` 아이콘으로 표시한다.
  아이콘은 **마지막 위치가 2분 이내일 때만** 표시하며, 오래된 위치는 실시간으로 표시하지 않는다.
  아이콘을 누르면 `/live?share=<shareId>`로 이동해 해당 세션을 바로 선택한다.
- `ttlMinutes`는 위치 갱신 시간이 아니라 **공유 세션 유효기간**이다. 화면을 닫으면
  갱신은 멈추지만 세션은 만료까지 남아 마지막 위치를 보여준다.
- 받은 위치 카드에는 좌표·주소와 함께 정적 지도 미리보기를 표시한다. 지도 타일은 수신 브라우저가 `MAP_TILE_URL`에서 직접 받아 합성하며 서버에는 좌표를 보내지 않는다.
- 상대가 오프라인이 되면 `/live`의 받은 공유 목록과 위치 카드에 `마지막 확인 · N분 전`을 표시한다. 채팅 헤더의 `Radio` 아이콘은 마지막 위치가 2분 이내면 초록(실시간), 공유 세션이 살아 있는 동안 오래된 위치면 노란색(마지막 확인)으로 남는다.
- 복호화 실패(내 봉투 없음/서명 불일치)는 조용히 무시하고 "아직 위치를 받지 못했습니다" 로 표시한다.

## 만료·중지

- `expires_at` 이 지나면 목록에서 사라지고, 전송은 `403` 이다.
- 소유자가 중지하면 `revoked_at` 이 채워지고 즉시 목록에서 빠진다.
- 지점 암호문은 세션 종료 후에도 남는다(수신자는 계속 열람 가능). 완전 삭제가 필요하면
  세션 삭제 시 `ON DELETE CASCADE` 로 함께 지운다.

## 자동 공유 쌍(확인 절차 생략)

- `LOCATION_AUTO_PAIRS=one:ssuhan`처럼 서버 allowlist를 설정하면 해당 두 계정 사이에
  **one→ssuhan, ssuhan→one 두 방향의 활성 공유 세션**을 서버가 자동 생성한다.
- 최초 1회 공유 화면에서 viewer를 고를 필요가 없고, 만료 전에 서버가 같은 세션의
  `expiresAt`을 연장한다. TTL 기본값은 7일(`LOCATION_AUTO_PAIR_TTL_MINUTES=10080`)이다.
- `LOCATION_AUTO_PAIR_INTERVAL_MINUTES`(기본 60분)마다 동기화하며, 서버 시작 후 5초 뒤
  한 번 즉시 실행한다.
- **두 계정을 모두 소유·동의한 경우에만 사용한다.** 타인 계정을 넣으면 상대방 동의 없이
  위치가 공유되는 구조가 되므로 금지한다. 중지하려면 allowlist에서 쌍을 제거하고
  기존 공유를 `/live`에서 중지(revoke)한다.
- `two` 등 테스트 계정은 계속 가입·로그인할 수 있다. 자동 공유 쌍에 넣지 않은 계정은
  기존처럼 `/live`에서 수동으로 공유 세션을 만든다.
- 로그인·기기 E2E 키·Android 위치 권한은 여전히 필요하다. 서버는 평문 좌표를 저장하지 않는다.

## 관리자 열람

- `ADMIN_USERNAMES` 계정은 **새 공유를 만들 때** viewer 로 자동 포함된다.
- 기존 공유는 관리자 콘솔의 `위치` 탭에서 **기존 공유에 관리자 추가**를 누르면
  활성 공유의 viewer 목록에 관리자 계정이 추가된다. 이미 저장된 point 에는 관리자
  봉투가 없으므로, **이후 전송되는 point 부터** 관리자 기기에서 복호화된다.
- 추가 작업은 `location.admins_enrolled` 감사 로그로 기록된다.

## Android 백그라운드 갱신

- 앱 포그라운드에서 네이티브 세션이 있고 위치 권한이 없으면 계산기 화면에 권한 안내 창이 뜬다. `권한 허용`으로 앱 사용 중 권한을 요청하고, `설정 열기`로 Android 앱 권한 화면에서 `항상 허용`을 선택한다.
- 네이티브 로그인 때 권한 창을 놓쳤거나 기존 세션으로 실행해도 다음 포그라운드 진입에서 다시 안내한다.
- 영구 Foreground Service/위치 알림은 사용하지 않는다. 1시간 주기 전송은 `ACCESS_BACKGROUND_LOCATION`(“항상 허용”)이 있어야 하며, 없으면 앱이 포그라운드일 때만 전송된다.
- 통화/메시지 알림은 백그라운드 수신을 위해 유지한다. 위치 알림만 제거되어 있다.

## 데이터 정리

만료·중지 후 7일이 지난 공유를 지우는 배치 스크립트가 있다. `location_shares` 삭제 시
`location_points`, `location_point_keys`, `location_share_viewers` 는 FK cascade 로 함께 지워진다.

```bash
pnpm build
pnpm location:cleanup
```

운영 앱은 `scripts/start.mjs` 가 시작 60초 뒤 1회, 이후 `LOCATION_CLEANUP_INTERVAL_HOURS`
(기본 24시간)마다 같은 스크립트를 자식 프로세스로 실행한다. 별도 cron 이 없어도 된다.

## 주소 표시

- 웹 `/live`: 복호화한 좌표를 브라우저에서 OpenStreetMap Nominatim 으로 역지오코딩해
  `시/도 + 구 + 동 + 도로명`을 함께 표시한다. 서버에는 좌표를 보내지 않는다.
  Nominatim 으로 좌표가 전송되므로 화면에 안내 문구를 표시하고, 실패 시 좌표만 남긴다.
  서버 CSP의 `connect-src`는 `https://nominatim.openstreetmap.org`를 허용해야 한다.
- 지도 타일 요청은 OSM 정책에 맞춰 문서 정책과 별개로 **origin Referer**를 보낸다.
  Referer 가 없으면 타일 서버가 `Access Blocked` 이미지를 반환할 수 있다.
- Android 지도: `Geocoder` 로 같은 주소를 비동기 조회한다. Geocoder 가 없거나 실패하면
  `주소 확인 불가`를 표시하고 기존 좌표/지도 표시는 유지한다.
- 메시지 위치 카드: 같은 브라우저 역지오코딩 주소와 `MAP_TILE_URL` 기반 정적 지도
  미리보기를 함께 표시한다. 예전에 보낸 `location-map.png` 첨부 + 좌표 메타데이터도
  같은 카드로 정규화해 소급 적용한다. 지도 타일을 불러오지 못하면 주소·좌표와 외부 지도 링크만 남긴다.

## APK 배포

운영 컨테이너의 `android-apk` 볼륨이 비어 있거나 이전 버전이면 `scripts/start.mjs`가
GitHub release의 `release.json`/`latest.json`/APK를 백그라운드에서 내려받아 교체한다.
기본 URL은 **버전이 없는** `https://github.com/hohyun94/OneMoments/releases/latest/download`
이므로 릴리스마다 환경변수를 바꿀 필요가 없다. `ANDROID_RELEASE_BASE_URL`은 특정
릴리스에 고정하거나 복구할 때만 사용하는 override다(상시 설정하지 않는다).
새 서버는 두 매니페스트 중 **더 높은 versionCode**를 선택하고, rolling 배포 중 구
컨테이너가 `latest.json`을 낮은 버전으로 덮어써도 `release.json`은 유지한다. 서버 시작을
막지 않으며 실패하면 `ANDROID_RELEASE_RETRY_MINUTES`(기본 5분) 간격으로 재시도한다.
릴리스 자산 이름이 매니페스트의 `file`과 달라도 `-calculator.apk` 이름을 한 번 더
시도하므로 기존 릴리스도 복구할 수 있다. bootstrap은 로컬 릴리스가 더 최신이면
다운그레이드하지 않는다. `ANDROID_RELEASE_BOOTSTRAP=false` 로 끌 수 있다.
비-Android release가 latest가 되는 저장소라면 `ANDROID_RELEASE_MANIFEST_URL`로
`android-latest` 같은 Android 전용 고정 채널을 지정한다.
읽기 전용 진단은 공개 `GET /api/android/status`, 수동 동기화는
`POST /api/android/sync`(Bearer `METRICS_TOKEN`)를 사용한다.

