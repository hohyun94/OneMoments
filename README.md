# OneMoments

개인용 **종단간 암호화(E2E) 메신저**(1:1·소규모 그룹), 웹 우선. 서버는 평문·대화 키·기기 개인키를 갖지 않고 **암호문 봉투만** 저장·중계한다.

**현재 단계: Post-MVP 기능 확장 (웹/PWA 기준, 네이티브 앱은 범위 외)**

## 구현된 것

- **웹 클라이언트** (`client/`): React 19 + Vite + Tailwind, 로그인/가입, 대화 목록, 채팅, 기기 관리, **연락처 관리**, **다크 모드·강조색 테마(프리셋/HEX, 계정 동기화)**, **비밀번호 표시/숨기기 토글**, **기기 플랫폼·마이크 확인**
- **E2E 암호화**: 브라우저에서 X25519/Ed25519 키 생성·보관(IndexedDB), 기기별 키 봉투, Ed25519 서명 검증
- **키 백업·기기 복구**: 복구 암호(PBKDF2+AES-GCM)로 기기 키를 암호화해 서버에 저장, 새 브라우저에서 복구(같은 기기 ID·이력 유지)
- **안전번호**: 활성 기기 공개키 지문(60자리) 표시, 기기 키 변경 시 경고 배너
- **계정/세션**: scrypt 비밀번호, HttpOnly 세션 쿠키, CSRF + Origin 가드, **같은 기기 재로그인 시 세션 회전**, **기기·세션별 무활동 자동 로그아웃(1분~4시간, 기본 5분)**, **관리자 전용 기기별 자동 로그아웃 해제**
- **삭제 정책**: 대화 숨김(내 화면만), **계정 익명화 삭제**(상대 이력 유지), **이 기기 키 삭제** 옵션
- **기기**: 키 등록·폐기, 폐기 시 세션 무효, **기기 별명(내 기기 목록·메시지 기기 표기)**, **대화 참여자에게 기기 이름·플랫폼 메타데이터 노출(1:1 메시지에 상대 기기 표시)**, **기기 간 이력 공유(옵션·기본 꺼짐, 새 기기에서 1:1 과거 이력 읽기)**, 새 기기는 이후 메시지만 수신
- **대화**: 1:1 중복 방지, 그룹 대화(최대 20명·소유자·이름 변경·참여자 추가·나가기), **초대 링크(7일·최대 10명)**, **그룹 Sender Keys**, **좌측 대화 목록 접기(기기 로컬 저장)**, 대화별 알림 음소거, **읽음 표시·읽지 않은 메시지 배지**, 실시간 수신·타이핑·presence, **Moments(24시간 선택 공개 스토리, 암호화 이미지·조회 기록)**
- **프로필·연락처**: **상태 메시지(공개 프로필, 최대 80자)**, **프로필 아바타(공개 이미지, 128px·64KB)**, **연락처 즐겨찾기**, **1:1 차단/해제(양방향 전송 차단)**, 즐겨찾기 우선 정렬, **마지막 접속 시간(옵트인 공개, 관리자는 공개 여부와 무관하게 열람)**, **로컬 별명(이 기기에서만 표시)**, **친구·그룹 초대 링크(복사/이메일 `mailto:` 전달, 주소 미수집)**
- **메시지**: AES-256-GCM 암호문 + 기기별 봉투, **X3DH signed prekey·Double Ratchet(v2)**, 서명, 멱등 전송, 기기 집합 검증(409), 복호화 실패 표시, **새 기기에서 봉투 없는 과거 메시지는 삭제하지 않고 “읽을 수 없음”으로 표시**, **같은 계정의 다른 기기에서 보낸 메시지에 기기 이름 표시**, **읽은 뒤 자동 삭제(대화별 1시간·1·7·30일, 참여자 전원 읽음 기준)**, **이모지 반응·답장·수정**, **답장 인용을 누르면 원문으로 이동**, **대화별 임시저장(초안, 기기 로컬·로그아웃 시 삭제)**, **전송 취소(모두에게서 삭제)·나에게만 삭제**, **한 번 보기(열람 시 서버 삭제)**, **링크 미리보기(암호문 안 OG 메타데이터, 서버 저장 없음)**, **로컬(IndexedDB) 검색**, **대화 내 검색(현재 대화 범위·결과 클릭 시 원문 이동)**, **저장한 메시지(북마크, IndexedDB·원문 이동)**, **오프라인 전송 큐(연결 복구 시 자동 재전송)**
- **파일 첨부**: 파일별 AES-GCM 암호화 후 암호문만 업로드, **이미지 인라인 미리보기·라이트박스·첨부 모아보기(사진/파일/음성)**, **음성 메시지 녹음·재생(최대 5분·파형·배속 포함)**, **전송 진행률·취소·재시도**, 로컬/S3 저장 선택, `Range` 부분 다운로드, 고아 첨부 TTL 정리, 참여자만 다운로드
- **1:1 음성·영상 통화(WebRTC)**: 통화 버튼 → 수신 벨(30초) → 수락/거절, 음소거·종료·카메라 끄기, 시그널링은 기존 WS(서버 무저장), 미디어는 P2P + TURN 폴백(단기 자격증명). **영상은 수락 전부터 내 카메라 미리보기**(마이크는 수락 후), **화면 공유(카메라와 동시 전송, 상대 화면에 "공유 중" 표시)·전면/후면 카메라 전환**, **상대 기기 선택 발신**, **기기 선택 다이얼로그**, **수락 후 SDP/ICE는 통화 중인 기기 사이에만**, **수신 벨소리·진동**(앱 활성 시), **벨 반복 초대(5초)**, 응답 전 종료 시 **부재중 Web Push**. **모바일: iOS Safari 는 수화부(`play-and-record`)로 재생, 안드로이드 앱은 수화부 기본 + 스피커 토글, 마이크 인터럽트 시 자동 재획득**. `CALL_VIDEO_ENABLED=false` 로 영상만 끌 수 있다
- **위치 공유**: 입력창 위치 버튼 → 권한 허용 → 좌표·정확도 미리보기 → 전송. **지도 타일을 설정하면 지도 이미지도 함께 전송**(발신자 브라우저에서 합성·암호화 첨부). 좌표는 **메시지 암호문 안에만** 담기고(서버 무저장), 카드에서 OpenStreetMap 링크로 열며 지도는 임베드하지 않는다
- **푸시·PWA**: VAPID Web Push(RFC 8291), **알림 기본 켜짐 — 사용자가 `알림 끄기` 를 누를 때만 꺼짐**(권한 있으면 자동 구독, 처음엔 첫 터치에서 1회 권한 요청, 로그아웃/재로그인 시 자동 복구), 서비스 워커, **오프라인 앱 셸**, **새 배포 감지 시 하단 새로고침 배너**(자동 리로드 없음), **새 기기 로그인 보안 알림(기존 기기로만·`/devices` 이동)**, PNG 192/512 아이콘, 로그아웃 시 서버 구독 행만 정리(기기 폐기 시 구독 정리)
- **성능**: 동시성 부하 테스트(Node/k6), 클라이언트 DR·첨부 암복호화 벤치마크
- **운영**: 프로덕션 UI 서빙 + CSP, `/metrics`(Prometheus), Redis/Dragonfly 다중 인스턴스 팬아웃, 마이그레이션 일회성 실행, 백업/복구 스크립트, 부하 테스트, 슬림 런타임 이미지
- **관리자 콘솔**: `ADMIN_USERNAMES` allowlist 전용 `/admin` — 개요 통계, 사용자·기기·세션 조회, 세션 강제 종료, **기기별 자동 로그아웃 해제/복원**, decoy 프로필 웹 관리, 감사 로그(메타데이터만)
- **테스트 388개**: 서버 184(183 passed·1 skipped: 단위·API·WS·버스·푸시(부재중 통화 포함)·초대·첨부 정리·첨부 삭제 정책·CSP/Permissions-Policy·decoy·관리자·자동 로그아웃(4시간 상한)·자동 삭제·테마·대화 UX·Moments·프로필/연락처·프로필 아바타·Google OAuth·기기 플랫폼·음성/영상 통화(수신 푸시)·통화 기록·관리자 기기 자동 로그아웃·기기 별명·대화 참여자 기기 이름 노출·기기 간 이력 공유) + 클라이언트 176(DR·X3DH/OPK·Sender Keys·첨부·음성·파형·백업·이력 키 재포장·기기 간 이력 공유 루프·프로필 저장·자동 로그아웃 정책(4시간 프리셋)·자동 삭제 옵션(1시간 포함)·테마·검색·Moments·비밀번호 표시 토글·기기/마이크 감지·벨소리/진동·통화 헬퍼·화면 공유(동시 전송)/카메라 전환·통화 미리보기·아바타·초대 메일·읽음 상세·i18n·날짜/시간 로케일·위치 페이로드/권한·대화 초안·로컬 별명·저장한 메시지·오프라인 큐·자동 로그아웃 해제·사이드바 접기 상태) + 브라우저 E2E 28(그룹·초대·이미지·반응·음성 녹음/재생·위치 공유·1:1 음성 통화·1:1 영상 통화·프로필 아바타·부재중 배지·Google 가입/로그인·로그인 테마·일기장/실시간 위치 다크 배경·자동 로그아웃·오프라인·대화 초안·대화 내 검색·로컬 별명·저장한 메시지·오프라인 전송 큐·영어 UI)

## 빠른 시작

DB는 외부에서 구성한다. 서버는 `DATABASE_URL` 만 요구한다.

```bash
pnpm install
cp .env.example .env      # DATABASE_URL, SESSION_SECRET 수정
pnpm db:migrate

# 터미널 1 — API :3900
pnpm dev
# 터미널 2 — 웹 :5173 (Vite가 /api, /ws 프록시)
pnpm dev:client
```

로컬 테스트용 DB가 필요할 때만:

```bash
docker compose -f docker-compose.db.yml up -d
docker exec onemoments-postgres psql -U onemoments -d onemoments -c "CREATE DATABASE onemoments_test"
```

## Coolify 배포 (PostgreSQL 컨테이너)

`docker-compose.coolify.yml` 하나로 **앱 + PostgreSQL 컨테이너**를 올린다. DB는 외부 포트를 열지 않고 내부 네트워크로만 통신하며, TLS·도메인은 Coolify가 처리한다.

1. Coolify → **New Resource → Docker Compose** → 저장소/브랜치 선택, Compose 파일 `docker-compose.coolify.yml`
2. 환경변수 주입

| 변수 | 필수 | 예시 |
|---|---|---|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | ✅ | `onemoments` / 긴 랜덤 값 / `onemoments` |
| `DATABASE_URL` | ✅ | `postgres://onemoments:<url-encoded-password>@postgres:5432/onemoments` |
| `SESSION_SECRET` | ✅ | `openssl rand -base64 48` (32자 이상) |
| `CORS_ORIGINS` | ✅ | `https://chat.example.com` |
| `ADMIN_USERNAMES` | — | 관리자 콘솔 allowlist(쉼표 구분, 소문자 username). 비우면 관리자 기능 비활성 |
| `LOCATION_AUTO_PAIRS` | — | 확인 없이 양방향 위치 공유를 자동 생성·갱신할 계정 쌍(`one:ssuhan`, 쉼표 구분). 두 계정 모두 소유·동의한 경우에만 사용. 그 외 테스트 계정은 기존 수동 공유 사용 |
| `DB_POOL_MAX` | — | `5` (인스턴스 수 × 값 ≤ DB max_connections) |
| `METRICS_TOKEN` | — | `/metrics` Bearer 토큰(운영 권장) |
| `REDIS_URL` | — | 기본 `redis://redis:6379` (compose에 Redis 포함) |
| `MIGRATE_ON_START` | — | 기본 `true`. 다중 인스턴스에서는 `false` |
| `BACKUP_MAX_BYTES` | — | 키 백업 블롭 최대 크기(기본 8MB, DR 세션·이력 키 포함) |
| `RECOVERY_CHALLENGE_TTL_SECONDS` | — | 복구 챌린지 유효 시간(기본 300초) |
| `ATTACHMENT_MAX_BYTES` | — | 첨부 암호문 최대 크기(기본 8MB) |
| `ATTACHMENT_DIR` | — | 첨부 저장 경로(compose에서 `/app/data/attachments` + 볼륨) |
| `ANDROID_APK_DIR` | — | APK 배포 경로(운영: `/app/data/android`, 영구 볼륨 필요) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | — | Web Push VAPID 키(`pnpm push:keys`). 없으면 푸시 비활성 |
| `VAPID_SUBJECT` | — | `mailto:` 또는 `https://` 연락처 |
| `PUSH_TTL_SECONDS` | — | 푸시 보관 TTL(기본 3600) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | — | Google OAuth 클라이언트(웹). 세 값이 모두 있어야 활성화 |
| `GOOGLE_REDIRECT_URL` | — | `https://<도메인>/api/auth/google/callback` (콘솔 등록값과 동일) |
| `APP_ORIGIN` | — | OAuth 완료 후 돌아갈 SPA 주소(기본: 리디렉션 URL 의 origin) |
| `SIGNUP_MODE` | `open` | 가입 정책. `invite` 면 관리자 콘솔에서 발급한 **초대 코드**가 필요하고, `closed` 면 가입을 막는다 |
| `LINK_PREVIEW_ENABLED` | `true` | 링크 미리보기(서버가 OG 메타데이터를 대신 가져옴, SSRF 방어 적용) |
| `MAP_TILE_URL` | — | 지도 타일 템플릿(예: `https://tile.openstreetmap.org/{z}/{x}/{y}.png`). 설정 시 위치 공유가 **지도 이미지**를 함께 보낸다(발신자 브라우저에서 합성, CSP `img-src` 에 해당 오리진 추가) |
| `CALL_ENABLED` | `true` | 1:1 통화 on/off(끄면 통화 버튼·시그널링 비활성) |
| `CALL_VIDEO_ENABLED` | `true` | 영상 통화 노출 on/off(끄면 영상 버튼 숨김, 음성은 유지) |
| `CALL_STUN_URLS` | — | 쉼표 구분 `stun:` URL(예: `stun:turn.example.com:3478`) |
| `CALL_TURN_URLS` / `CALL_TURN_SECRET` | — | `turn:`/`turns:` URL + coturn `static-auth-secret`(둘을 함께 설정) |
| `CALL_RING_TIMEOUT_SECONDS` | `30` | 수신 벨 타임아웃 |
| `CALL_TURN_TTL_SECONDS` | `600` | TURN 단기 자격증명 만료 |

3. `app` 서비스에 도메인을 연결하고 **포트 8080**, HTTPS를 켠다.
4. 배포 → 기동 시 `scripts/start.mjs`가 마이그레이션을 적용한 뒤 서버를 띄운다.
5. 확인: `https://<도메인>/healthz`, `/readyz`, 로그인 후 쿠키가 `Secure; HttpOnly`인지 확인.

자세한 절차·백업·트러블슈팅: [`docs/05-deploy-coolify.md`](docs/05-deploy-coolify.md)

> compose에는 메시지 팬아웃용 **Redis**가 포함되어 있다. Dragonfly를 쓰려면 image만 교체하면 된다(Redis 호환).
> 여러 인스턴스로 늘릴 때는 `MIGRATE_ON_START=false`로 두고 마이그레이션을 일회성으로 실행한다
> (`docs/06-operations.md`).

> Coolify의 **내장 PostgreSQL 리소스**를 쓰려면 compose에서 `postgres` 서비스를 제거하고,
> `DATABASE_URL`을 그 리소스의 내부 주소로 지정하면 된다(백업·모니터링은 Coolify가 관리).

## 검증

```bash
pnpm verify:full   # 서버 타입 체크 + 서버 테스트 + 클라이언트 테스트 + 서버·클라이언트 빌드
pnpm test:e2e      # 빌드 후 Chrome 2개로 가입→대화→새로고침→DB 평문 부재 검증
pnpm verify:all    # 위 두 가지를 순차 실행
# 운영 도구
pnpm db:backup     # BACKUP_DOCKER_CONTAINER 또는 pg_dump
pnpm db:load-test  # BASE_URL, MESSAGE_COUNT
pnpm messages:cleanup  # 읽은 뒤 자동 삭제 정리(크론 권장)
pnpm moments:cleanup   # 만료된 Moments·고아 이미지 정리(크론 권장)
# 외부 DB: TEST_DATABASE_URL=postgres://... pnpm test
# E2E DB: E2E_DATABASE_URL=postgres://... pnpm test:e2e (이름에 'e2e' 포함 필요)
# E2E는 시스템 Chrome(channel)을 사용한다. 브라우저 바이너리는 내려받지 않는다.
```

프로덕션 빌드는 `pnpm build` 하나로 서버(`dist/`)와 클라이언트(`client/dist/`)를 모두 만들고,
서버가 같은 도메인에서 클라이언트를 서빙한다.

## 암호화 모델 요약

- 클라이언트: 콘텐츠 키(AES-256-GCM) + X3DH(OPK·signed prekey) 또는 레거시 X25519 ECDH→HKDF 봉투 + Ed25519 서명
- 서버: `ciphertext`, 기기별 `wrapped_key`, 서명만 보관. **복호화 경로 없음**
- 규격·위협 모델·데이터 모델: [`docs/02-architecture.md`](docs/02-architecture.md)

## 문서

- [제품 정의](docs/00-product.md) — 타깃, 핵심 시나리오, MVP 범위, 확정 결정
- [요구사항](docs/01-requirements.md) — 기능/비기능 요구사항과 수용 기준
- [아키텍처·보안 설계](docs/02-architecture.md) — E2E 암호 설계, 데이터 모델, API, 위협 모델
- [화면 와이어프레임](docs/04-wireframes.md) — 로그인·대화 목록·채팅·기기/안전번호
- [로드맵](docs/03-roadmap.md) — 마일스톤과 완료 기준
- [Coolify 배포](docs/05-deploy-coolify.md) — PostgreSQL 컨테이너, 환경변수, 백업, 트러블슈팅
- [운영 가이드](docs/06-operations.md) — 다중 인스턴스(Redis/Dragonfly), 마이그레이션, 모니터링, 부하 테스트
- [백업·복구](docs/07-backup-restore.md) — pg_dump/restore, Coolify 예약 작업, 리허설 체크리스트
- [키 백업·기기 복구](docs/08-key-backup.md) — 복구 암호, 백업 블롭, 복구 절차와 한계
- [그룹 대화](docs/09-groups.md) — 기기별 봉투, 참여자 추가, 인원 제한과 한계
- [파일 첨부](docs/10-attachments.md) — 파일별 암호화, 저장·접근 제어, 백업과 한계
- [Google OAuth](docs/27-google-oauth.md) — `state`+PKCE, 1회용 티켓, 계정 연결/해제, 운영 설정
- [1:1 음성·영상 통화](docs/29-voice-call.md) — WebRTC P2P/TURN, WS 시그널링, 상태 머신, coturn 설정, **인터넷망 배포 체크리스트**
- [위치 공유](docs/30-location-share.md) — 암호문 안 좌표 페이로드, 권한/프라이버시, 오류 처리, E2E 검증
- [TURN(coturn) compose](docker-compose.turn.yml) — 인터넷/제한망 통화용 릴레이 서버(공인 IP)
- [Double Ratchet](docs/11-double-ratchet.md) — v2 세션·DH 래칫, 이력 키, 백업과 한계
- [Sender Keys](docs/14-sender-keys.md) — 그룹 체인 배포, 회전, 백업과 보안 한계
- [X3DH](docs/15-x3dh.md) — signed prekey, 최초 세션, 백업과 OPK 후속
- [네이티브 앱 평가(참고, 범위 외)](docs/16-native-app.md) — React Native/Flutter, 키 보관, APNs/FCM, 결정 게이트
- [로컬 웹 테스트](docs/17-web-test.md) — 브라우저/PWA 접속 URL, 시나리오, 환경 초기화
- [Decoy 프로필](docs/18-decoy-profile.md) — 배포 관리자 CLI·관리자 콘솔, 별도 비밀번호, 격리와 한계
- [관리자 콘솔](docs/21-admin-console.md) — `ADMIN_USERNAMES`, 메타데이터 조회, 세션 강제 종료, decoy 웹 관리, 감사 로그
- [자동 로그아웃](docs/19-auto-logout.md) — 기기·세션별 1분~4시간(프리셋 1·5·10·30분·1·2·4시간, 기본 5분), 메모리 캐시 제거, 강제 로그인
- [읽음 표시](docs/20-read-receipts.md) — 읽음 커서 API, 1:1/그룹 표기, 5초 갱신, 참여자별 읽은 시각
- [다국어(i18n)](docs/32-i18n.md) — 한국어/영어 사전, 인증·대화 목록·새 대화·초대 화면 적용, 점진 마이그레이션 규칙
- [읽은 뒤 자동 삭제](docs/22-auto-delete.md) — 대화별 옵션, 전원 읽음 기준, 서버 삭제와 크론
- [화면 테마](docs/23-accent-theme.md) — 다크 모드, 프리셋/HEX 강조색, 계정 동기화
- [대화 UX](docs/24-conversation-ux.md) — 반응·답장·수정·삭제, 로컬 검색
- [대화 초안·답장 이동·업데이트 알림](docs/35-drafts-and-updates.md) — 기기 로컬 초안, 인용 클릭 점프, 새 버전 배너, 자동 삭제 1시간
- [대화 내 검색·새 기기 로그인 알림](docs/36-in-conversation-search-login-alert.md) — 대화 범위 로컬 검색, 새 기기 로그인 Web Push, SW `url` 이동
- [로컬 별명·저장한 메시지](docs/37-local-alias-bookmarks.md) — 기기별 별명, IndexedDB 북마크와 원문 이동
- [오프라인 전송 큐](docs/38-offline-outbox.md) — 실패 메시지 로컬 보관, 순서 보존 재전송, 자동/수동 재시도
- [좌측 목록 접기·상대 기기 이름](docs/39-sidebar-collapse-device-labels.md) — 로컬 접기 상태, 참여자 전용 기기 이름/플랫폼 메타데이터, 1:1 기기 라벨
- [기기 간 이력 공유](docs/42-cross-device-history-share.md)
- [Moments](docs/25-moments.md) — 24시간 선택 공개 스토리, 암호화 이미지, 조회
- [프로필·연락처](docs/26-contacts-profile.md) — 상태 메시지, 즐겨찾기, 1:1 차단/해제와 한계
- [가입 정책(초대 코드)](docs/34-signup-invites.md) — SIGNUP_MODE, 발급·폐기·소모 규칙, Google 가입 차단
- [링크 미리보기](docs/33-link-preview.md) — OG 메타데이터 수집, 암호문 내 저장, SSRF 방어와 한계
- [프로필 아바타](docs/31-profile-avatar.md) — 공개 이미지 결정, 업로드·서빙 API, 크기/캐시, 프라이버시 한계
- [기기·마이크 감지](docs/28-device-capabilities.md) — 플랫폼 메타데이터, 마이크 권한 확인, 프라이버시와 한계
- [푸시·PWA](docs/12-push-mobile.md) — Web Push, VAPID, 서비스 워커, 모바일 대응
- [성능·부하 테스트](docs/13-performance.md) — 동시성·k6, 클라이언트 암복호화 프로파일링

## 원칙

1. 서버는 **평문·대화 키·기기 개인키**를 갖지 않는다.
2. 결정은 문서에 먼저 남긴다.
3. 개인정보는 최소한으로 수집한다(메타데이터 포함).
