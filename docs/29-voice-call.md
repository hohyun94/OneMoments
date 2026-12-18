# 1:1 음성·영상 통화 (WebRTC)

메신저 안에서 **1:1 음성·영상 통화**를 제공한다. 범위는 **1:1 만**(그룹 통화는 SFU 단계에서 별도 설계)이다.
영상은 `CALL_VIDEO_ENABLED=false` 로 끌 수 있다(`docs/00-product.md` 의 범위 외 항목 중 하나를 좁혀 구현).

## 1. 설계 요약

| 요소 | 선택 | 이유 |
|---|---|---|
| 미디어 | **WebRTC P2P(브라우저 간 직접)** | 서버가 음성을 저장·복호화하지 않아 E2E 원칙과 충돌하지 않는다 |
| 시그널링 | 기존 **인증된 WebSocket**(`/ws`) | 세션·기기 인증, 다중 인스턴스 팬아웃(Redis) 재사용 |
| NAT 통과 | STUN + **TURN 폴백**(coturn) | P2P 실패율 10~20% 대비. 서버는 암호문만 중계 |
| 서버 저장 | **메타데이터만**(통화 기록) | `call_logs` 에 시작/응답/종료 시각·상태·길이·미디어만 저장. 내용·녹음 없음 |
| 암호화 | DTLS-SRTP(기본) | 피어 간 E2E. TURN 은 암호문만 전달하므로 내용을 볼 수 없다 |

> 통화는 **메시지 이력·검색·암호문 저장 대상이 아니다.** 서버는 “언제 통화를 시도했고 어떻게 끝났는지”만
> `call_logs` 에 남기며(사용자별 조회), 오디오/영상 내용은 저장하지 않는다.

## 2. 자원 사용량 (근거)

| 구간 | 자원 | 수치 |
|---|---|---|
| 시그널링 | 서버 CPU/대역 | 통화당 SDP 4~8KB + ICE candidate 수십 개 → **<100KB**, CPU 무시 가능 |
| 미디어(P2P) | 서버 | **0** (피어 간 직접) |
| 미디어(TURN 경유, 음성) | 서버 **대역폭** | 방향당 32kbps(Opus) × 2 = 64kbps ≈ **28.8MB/시간/통화**, CPU 낮음 |
| 미디어(TURN 경유, 영상 720p) | 서버 **대역폭** | 방향당 0.6~1Mbps(VT2 레이어) × 2 ≈ **1~1.8GB/시간/통화** |
| 클라이언트 | CPU/배터리 | 음성 1코어의 2~10%, 영상 720p 는 20~40% + 발열 |

- 하루 20통 × 10분, 절반이 TURN 경유여도 **≈ 48MB/일(월 1.5GB)** 수준이다(음성 기준).
- **영상은 TURN 경유 시 시간당 1GB 이상**이므로, 릴레이 대역폭/요금을 먼저 확인하고 `CALL_VIDEO_ENABLED` 로 노출을 조절한다.
  P2P 성공 시에는 영상도 서버 부하가 0 이다.
- **그룹 통화**는 SFU(서버 미디어 종단)가 필요해 E2E 설계(SFrame)와 함께 별도 단계로 다룬다.

## 3. 흐름

```
[A] 발신자                         서버(WS)                       [B] 수신자
 call.invite ───────────────▶ 참여자·1:1 검증 → 중계 ──────────▶ call.invite (벨)
 getUserMedia(audio[+video])                                ⋯ 벨 UI
                            ◀──────────── call.accept ────────────  getUserMedia(audio[+video])
 createOffer / setLocalDescription
 call.signal(offer) ─────────▶ 중계 ──────────────────────────▶ setRemoteDescription
                     ◀────────── call.signal(answer) ───────────  createAnswer
 ICE candidate 양방향 중계(call.signal)
 === DTLS-SRTP 오디오(+영상) P2P (TURN 불가 시 릴레이) ===
 call.end ──────────────────▶ 중계 ──────────────────────────▶ call.ended
```

- 서버는 SDP/ICE 를 **해석하지 않고 그대로 전달**한다. 라우팅은 2단계다.
  - **벨(선택한 기기 단위)**: 발신자가 `GET /api/call/targets` 로 상대의 **온라인 세션 + Web Push 구독이 있는 세션(로그인된 브라우저)** 목록을 받아 하나를 고르고, `call.invite` 에 `toDeviceId` 를 붙여 **그 기기에만** 벨을 울린다. 온라인이면 WS 로 즉시, 오프라인이지만 Web Push 구독이 있으면 **Web Push 알림**(high 우선순위, TTL 링+5초)으로 깨운다. 둘 다 아니면 발신 자체가 불가(`CALL_TARGET_OFFLINE` 오류). `toDeviceId` 가 없는 초대(구버전)는 상대 사용자의 모든 기기로 폴백한다.
  - **통화 구간(기기 단위)**: `call.signal`·`call.screen` 은 `toDeviceId` 기기에만, `call.accepted`·`call.declined`·`call.ended` 는 대상 기기 + 내 다른 기기(벨 정지)로 보낸다.
## 4. 프로토콜

### 클라이언트 → 서버

| 타입 | 필드 | 검증 |
|---|---|---|
| `call.invite` | `conversationId`, `callId`(uuid), `media`(`audio`\|`video`, 기본 `audio`) | 참여자 + **direct 대화**만 |
| `call.accept` | `conversationId`, `callId`, `media`(수락한 미디어) | 동일 |
| `call.decline` | `conversationId`, `callId`, `reason?`(`declined`\|`busy`\|`unsupported`) | 동일 |
| `call.cancel` | `conversationId`, `callId` | 동일 |
| `call.end` | `conversationId`, `callId`, `reason?`(`hangup`\|`failed`\|`timeout`) | 동일 |
| `call.signal` | `conversationId`, `callId`, `signal{ description?, candidate? }` | SDP ≤ 64KB, candidate ≤ 2KB |
| `call.screen` | `conversationId`, `callId`, `sharing`(boolean) | 참여자 + **direct 대화**만. 미디어 없이 상태만 중계 |

### 서버 → 클라이언트(중계)

`call.invite`(·`createdAt`) / `call.accepted` / `call.declined` / `call.cancelled` / `call.ended` / `call.signal`
— 모두 `conversationId`, `callId`, `fromUserId`, `fromDeviceId` 를 포함한다.

### 오류 코드

| 코드 | 의미 |
|---|---|
| `CALL_REQUIRES_DIRECT` | 그룹 대화(참여자 2명 그룹 포함) — v1 범위 밖 |
| `CONVERSATION_NOT_FOUND` | 비참여자(대화 존재 여부도 숨김) |
| `INVALID_FRAME` | SDP/ICE 형식 오류 |
| `RATE_LIMITED` | 프레임 폭주(10초당 120개) |

## 5. ICE/TURN 설정

`GET /api/call/config`(세션 필요, `Cache-Control: private, no-store`) 응답:

```json
{
  "enabled": true,
  "iceServers": [
    { "urls": ["stun:turn.example.com:3478"] },
    { "urls": ["turn:turn.example.com:3478?transport=udp", "turns:turn.example.com:5349"],
      "username": "1794672294:<userId>", "credential": "<base64 HMAC-SHA1>" }
  ],
  "ringTimeoutSeconds": 30,
  "videoEnabled": true,
  "media": ["audio", "video"]
}
```

| 환경변수 | 의미 |
|---|---|
| `CALL_ENABLED` | 전체 on/off(기본 true) |
| `CALL_VIDEO_ENABLED` | 영상 통화 노출(기본 true). false 면 헤더에 영상 버튼이 숨고 `/api/call/config` 에서 `videoEnabled=false` |
| `CALL_STUN_URLS` | 쉼표 구분 `stun:` URL |
| `CALL_TURN_URLS` | 쉼표 구분 `turn:`/`turns:` URL |
| `CALL_TURN_SECRET` | coturn `static-auth-secret` (URLS 를 넣으면 **필수**) |
| `CALL_TURN_TTL_SECONDS` | 자격증명 만료(기본 600초) |
| `CALL_RING_TIMEOUT_SECONDS` | 벨 타임아웃(기본 30초) |

- TURN 자격증명은 **coturn REST 규약**: `username = "<만료 unix>:<userId>"`,
  `credential = base64(HMAC-SHA1(secret, username))`. 사용자·시간에 묶여 재사용 기간이 짧다.
- 잘못된 스킴(예: `CALL_STUN_URLS=turn:...`)은 **기동 실패**로 알린다.

### coturn 예시

같은 저장소의 **`docker-compose.turn.yml`** 을 그대로 쓸 수 있다(공인 IP 서버에서 단독 실행).

```bash
# TURN 서버(공인 IP 가 있는 VPS)
CALL_TURN_SECRET=<앱과 동일한 값> docker compose -f docker-compose.turn.yml up -d

# 앱 서버 환경변수
CALL_TURN_URLS=turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349
CALL_TURN_SECRET=<동일한 값>
```

```yaml
  turn:
    image: coturn/coturn:4.6.2
    restart: unless-stopped
    network_mode: host          # UDP 릴레이 포트를 그대로 쓴다
    command:
      - --listening-port=3478
      - --tls-listening-port=5349
      - --static-auth-secret=${CALL_TURN_SECRET}
      - --realm=onemoments
      - --use-auth-secret
      - --fingerprint
      - --no-multicast-peers
      # 사설/링크로컬 대역 릴레이 차단(SSRF·내부망 접근 방지)
      - --denied-peer-ip=10.0.0.0-10.255.255.255
      - --denied-peer-ip=172.16.0.0-172.31.255.255
      - --denied-peer-ip=192.168.0.0-192.168.255.255
      - --min-port=49160
      - --max-port=49200
      # NAT 뒤 서버: --external-ip=<공인IP>/<사설IP>
      # turns(TLS): --cert / --pkey 경로 필요
```

- 방화벽: `3478/udp`, `5349/tcp(및 udp)`, 릴레이 범위 `49160-49200/udp` 개방.
- 제한망(사내·모바일)은 UDP 가 막히므로 **`turns:`(TLS)** 를 함께 제공하는 것을 권장한다.
- **443/tcp 는 앱 프록시가 쓰는 경우가 많다.** coturn TLS 는 5349 를 쓰고, `turns:443` 이 꼭 필요하면
  coturn 전용 공인 IP 를 따로 두고 그 IP 의 443 에 바인딩한다.
- 앱 서버와 coturn 의 **시계가 어긋나면**(만료 검증 실패) 자격증명이 거부된다. NTP 를 켠다.


## 6. 보안·프라이버시

- **내용 비저장**: 서버는 오디오를 받지 않는다. TURN 경유 시에도 DTLS-SRTP 암호문만 중계한다.
- **IP 노출**: P2P 성공 시 상대에게 내 공인 IP 가 보인다. 필요하면 “항상 릴레이” 옵션(추후)으로 회피한다.
- 시그널링은 기존 세션 쿠키 + Origin 검증이 적용된 `/ws` 로만 오간다.
- 마이크·카메라 권한은 `getUserMedia({audio:true})`(음성) / `{audio:true, video:{...}}`(영상) 로만 요청하며, 통화 종료 시 **모든 트랙 stop**.
- 자동 재생 정책: 수신 통화는 사용자 제스처(수락 버튼) 후에만 오디오를 재생한다.

## 7. 클라이언트 UX

| 위치 | 동작 |
|---|---|
| 대화 헤더(1:1) | **음성 통화**·**영상 통화** 버튼 — `CALL_ENABLED`/`CALL_VIDEO_ENABLED=false` 면 각각 숨김 |
| 발신 중 | “연결 중…” 바 + 취소. 30초 타임아웃 |
| 수신 | 모달: 발신자 이름, **수락 / 거절**. 거절 시 상대에게 `declined` |
| 통화 중(음성) | 하단 바: 통화 시간, **음소거**, **종료**. 안드로이드 앱에서는 **수화부↔스피커** 전환 버튼도 표시. 상대가 끊으면 자동 종료 + 안내 |
| 발신 중(영상) | **상대 수락 전부터 내 카메라 미리보기**(전체 화면, 좌우 반전) + 상대 영역은 "연결 대기" 플레이스홀더. 카메라 끄기·**통화 취소** |
| 통화 중(영상) | 전체 화면 패널: 원격 영상 + 우하단 **내 미리보기**, **음소거·카메라 끄기/켜기·종료**. 연결 후에는 **화면 공유**(지원 브라우저), 카메라가 2개 이상이면 **전면/후면 전환** |
| 화면 공유(내가) | 내 화면은 **작은 썸네일 타일**로, 내 카메라는 계속 우하단에 유지. “화면 공유 중” 배지. 상대는 내 화면을 크게 + 내 카메라를 작게 본다 |
| 화면 공유(상대가) | 무대(큰 화면)가 상대 화면으로 바뀌고 **“상대가 화면 공유 중”** 배지 + 상대 카메라 작은 타일 |
| 오류 | 마이크/카메라 권한 거부, 수락 없음(타임아웃), 연결 실패(`failed`) 안내 |

- 다중 기기: **수신자**의 모든 기기에 벨이 울리고, 먼저 수락한 기기와 연결한다. 나머지 기기는 `call.accepted` 수신 시 벨을 닫는다.
- **발신자**의 다른 기기(같은 계정)에는 `call.invite`/`call.signal` 이 가지 않으므로 벨이 울리지 않는다(서버가 `fromUserId` 로 제외, 클라이언트도 `fromUserId === 내 계정` 프레임을 무시).
- 수락 후 SDP/ICE 는 `toDeviceId` 로 **통화 중인 두 기기 사이에만** 오간다(같은 계정의 다른 기기·수락하지 않은 기기로 퍼지지 않는다).

### 수신 알림(벨) 흐름

| 상황 | 동작 |
|---|---|
| 발신 버튼 | `GET /api/call/targets?conversationId=` 로 상대의 **온라인 기기 + 백그라운드 브라우저(Web Push)** 조회 → 0대면 "상대 기기가 온라인이거나 알림을 받을 수 있을 때만 통화를 걸 수 있습니다" 안내(발신 불가), 1대면 바로, 여러 대면 **기기 선택 다이얼로그**(온라인/백그라운드 표시) |
| 선택한 기기에 벨 | 온라인: `call.invite`(`toDeviceId`) WS 프레임으로 **즉시** 벨. 오프라인 브라우저: **Web Push**(`type:"call", kind:"incoming"`, high, TTL 링+5초, 대상 구독 한정) → 시스템 알림 → 탭/클릭으로 앱을 열면 WS 재연결 후 5초 재초대 |
| 벨을 받을 수 있는 기기 없음 | 발신 불가(`CALL_TARGET_OFFLINE`). 부재중 알림(Web Push)만 남는다 |
| 앱이 살아 있을 때 벨 | WebAudio **벨소리**(880/1174Hz 2음 패턴 반복) + `navigator.vibrate` 반복. **탭이 뒤에 있으면**(`document.hidden`) 같은 `tag` 로 서비스 워커 **시스템 알림**도 띄운다 |
| 벨 반복 | 발신자가 링 타임아웃(기본 30초)까지 **5초마다 같은 `callId`·`toDeviceId` 로 초대 재전송**(WS 재연결 대비). 수신기는 같은 `callId` 재초대를 busy 거절하지 않는다 |
| 수락/거절/취소/종료 | 벨소리·진동 정지, 다른 기기 상태 정리(`accepted`/`declined`) |

### 수신자가 두 세션에 동시에 로그인한 경우

| 세션 상태 | 벨 | 설명 |
|---|---|---|
| 둘 다 **온라인** | 발신자가 **고른 한 세션에만** 울림 | 나머지 세션은 울리지 않는다. 수락 후 다른 기기 상태 정리(`accepted`/`declined`, 방향이 incoming·울리는 중일 때만 정지) |
| 온라인 1대 + 오프라인 브라우저(Web Push) 1대 | **둘 다 후보** | 온라인은 즉시 벨, 오프라인 브라우저는 Web Push 알림. 고른 한 세션에만 간다 |
| 온라인 0대 + Web Push 1대 | **푸시로만** | 알림 탭 후 앱이 열리며 WS 재연결 → 재초대 → 수락 |
| Web Push 구독도 없음 | 발신 불가 | "상대 기기가 온라인이거나 알림을 받을 수 있을 때만…" |

- 수신 기기는 **로컬 링 타임아웃(링 타임아웃+10초)** 을 둬서, 발신자가 사라져도 무한히 울리지 않는다.
- 부재중 푸시는 **오프라인 기기에만** 보낸다(온라인 기기는 WS 취소로 이미 처리).
- 수신(벨) 푸시는 **발신자가 고른 오프라인 기기에만** 보낸다(Web Push, 10초 스로틀).
- 부재중 알림은 오프라인 기기에만 보낸다(Web Push). 거절·다른 기기 수락·종료 시 대상 기기의 수신 알림은 같은 `tag` 의 `kind:"ended"` 푸시로 조용히 교체된다.
- Web Push 설정·payload 는 `docs/12-push-mobile.md` 참고.
- 브라우저 한계: 로그인만 되어 있고 **알림을 켠(구독한)** 브라우저는 탭이 뒤에 있거나 닫혀도 통화 대상에 남는다. 구독이 없으면 WS 가 살아 있는 동안(온라인)만 벨이 울린다.
- 통화 상태는 **메모리에서만** 관리한다(새로고침 시 통화 종료).
- **전역 수신**: 로그인 후 모든 화면(대화 목록·대화방·기기 관리·Moments·연락처)에 실시간 연결과 통화 UI가 유지되어
  어느 화면에 있든 벨이 울린다(`RealtimeLayout`).
- **재연결**: 통화 중 `connectionState=disconnected` 가 되면 발신자가 **ICE restart** 로 재협상하고,
  20초 내 복구되지 않으면 종료 안내를 띄운다.
- **통화 기록**(`GET /api/conversations/:id/calls`): 시작/응답/종료 시각과 상태(완료·부재중·거절·취소·실패), 길이, **미디어(음성/영상)** 만 저장한다.
  녹음·내용은 저장하지 않으며, 대화 헤더의 **통화 기록** 버튼에서 최근 50건을 본다(영상 통화는 “영상 발신 통화” 처럼 표시).
- **부재중 배지**: 대화 목록에서 수신자가 아직 확인하지 않은 부재중 통화 수를 빨간 배지로 보여준다.
  대화를 열면 `POST /api/conversations/:id/calls/seen` 으로 확인 처리되어 배지가 즉시 사라진다(통화 종료/취소 시 목록을 무효화).
- **부재중 푸시**: 응답 전에 끝난 통화(`missed`)는 수신자의 구독 기기로 **Web Push** 알림을 보낸다
  (`type:"call"`, “부재중 음성/영상 통화가 있습니다.”, 대화 ID·callId·미디어만). 발신자·내용은 담지 않는다.
- **화면 공유(동시 전송)**: 연결 시 비디오 m-line 을 **카메라(0) · 화면(1)** 두 개로 미리 협상한다.
  공유를 시작하면 화면 트랜시버의 송신 트랙만 `replaceTrack` 하므로 **재협상 없이** 카메라와 화면이 동시에 흐른다.
  - **m-line 은 offer 를 만드는 쪽(발신자)만 추가**한다. 수신자가 미리 `addTransceiver` 하면 offer 의 m-line 과
    연결되지 않아 answer 가 `recvonly` 가 되고 미디어가 흐르지 않는다. 수신자는 offer 로 생성된 트랜시버에
    `replaceTrack` 으로 자기 트랙을 붙이고 `direction="sendrecv"` 로 바꾼다.
  - 공유 상태는 `call.screen` 프레임(`{ sharing: boolean }`)으로만 알린다(서버 저장 없음).
    수신 측은 **“상대가 화면 공유 중”** 배지와 함께 상대 카메라를 작은 타일로 보여준다.
  - 브라우저의 “공유 중지” 로 끝내도 `track.onended` 가 상태·송신을 정리하고 `call.screen(false)` 를 보낸다.
  - 모바일 Safari 처럼 API 가 없는 브라우저에서는 버튼을 숨긴다.
- **카메라 전환**: `enumerateDevices()` 의 `videoinput` 이 2개 이상일 때만 버튼을 노출하고,
  미리보기 단계에서는 미리보기 스트림을, 연결 후에는 **카메라 트랜시버의 트랙만** 교체한다(화면 공유와 독립).

### 모바일에서 “전화처럼” 동작

- **iOS Safari(iOS 17+)** — 수락/발신 제스처에서 `navigator.audioSession.type = "play-and-record"` 로
  통화 오디오 세션을 명시한다. 수화부(earpiece)로 재생되고 마이크가 함께 유지되며, 통화가 끝나면 `auto` 로 되돌린다.
  (WebKit 은 getUserMedia 시 자동 추론하지만, 명시하면 무음 스위치·잠금 상태에서도 안정적이다. 최신 WebKit 은
  `play-and-record` 시 통화 볼륨/라우팅을 확실히 적용하도록 수정되었다.)
- **안드로이드 네이티브 래퍼** — 웹 API 로는 수화부를 고를 수 없으므로 커스텀 `CallAudio` 플러그인이
  `AudioManager`(`MODE_IN_COMMUNICATION` + `setSpeakerphoneOn`)로 라우팅한다. 음성 통화 기본은 **수화부**이고
  통화 중 **스피커 토글**이 나타난다. 이를 위해 매니페스트에 `RECORD_AUDIO`·`CAMERA`·`MODIFY_AUDIO_SETTINGS` 를 선언한다.
- **안드로이드 모바일 브라우저(Chrome)** — WebRTC 오디오를 수화부로 보내는 웹 API 가 아직 없다(Chromium 미해결 이슈).
  스피커 출력이 기본이며, 수화부가 필요하면 **네이티브 앱**이나 유선/블루투스 헤드셋을 사용한다.
- **마이크 인터럽트 복구** — iOS 에서 전화·시리 등으로 오디오 세션이 끊기면 트랙이 살아 있어도 무음이 될 수 있다.
  트랙 `mute`/`ended` 또는 화면 복귀 시 마이크를 다시 얻어 `RTCRtpSender.replaceTrack` 으로 교체한다.
  수락 버튼 제스처 안에서 마이크 요청을 먼저 시작해 모바일 브라우저의 제스처 요구도 만족시킨다.

## 8. 상태 머신

```
idle ──invite(발신)──▶ outgoing ──accepted──▶ connecting ──connected──▶ active
  │                        │                     │                        │
  │                        ├─ declined/cancel ───┴─ failed ───────────────┤
  │                        ▼                                              ▼
  └──invite(수신)──▶ ringing ──decline/ timeout ──▶ ended ◀──────── end ──┘
```

- `active` 는 `RTCPeerConnection.connectionState === "connected"` 를 뜻한다.
- `ended` 는 3초 후 `idle` 로 돌아가고 UI 만 정리한다(서버 상태 없음).

## 9. 검증

| 계층 | 내용 |
|---|---|
| 서버(WS) | 1:1 초대 중계(음성/영상 미디어 보존), **발신자 사용자의 모든 기기 미반향**(PC·모바일 동시 로그인 시 반대 기기 벨 없음), signal/accepted/ended 중계, 그룹 거부(`CALL_REQUIRES_DIRECT`), 비참여자 404 |
| 서버(REST) | `/api/call/config` 인증, ICE 목록, `videoEnabled`, TURN 자격증명 HMAC, 스킴 검증·시크릿 필수 |
| 서버(기록·푸시) | `finishCallLog` 가 확정 상태·수신자·미디어를 반환, 부재중만 Web Push(`type:"call"`, 발신자·SDP 미포함) |
| 서버(WS) | `call.screen` 상태 중계(발신자 기기 미반향, `sharing` 보존) |
| 클라이언트 | 상태 머신, ICE 설정 정규화, 발신/수락/종료 핸들러, 통화 기록 라벨(음성/영상), 카메라 전환·화면 공유·**오디오 세션/수화부·스피커**·**마이크 재획득** 헬퍼 |
| E2E | 가짜 마이크·카메라(`--use-fake-device-for-media-stream`) 2브라우저: 음성 발신 → 수락 → 연결 → 음소거 → 종료 / 영상 발신 → **수락 전 내 미리보기 재생(videoWidth>0)+상대 대기 영역** → 수락 → 원격 영상 재생 → 카메라 끄기 → 종료 |

## 10. 한계·후속

- 그룹 통화: SFU(mediasoup/LiveKit) 필요. E2E 를 유지하려면 insertable streams(SFrame) 설계가 선행되어야 한다.
- 영상: 1:1 만 지원. 720p 상한이고, TURN 경유 시 대역폭이 크므로(시간당 1GB+) 릴레이 한도·요금을 모니터링한다.
  화면 공유·전면/후면 전환·시뮬캐스트 레이어 선택은 후속.
- 영상 발신은 **카메라만 먼저 켜고(미리보기), 마이크는 수락 후** 획득한다. 권한 거부 시 초대를 보내지 않는다.
- 통화 기록 보존 기간/삭제 정책은 아직 없다(현재 최근 50건 조회, 대화 삭제 시 cascade).
- 다중 기기 동시 수락 경합(먼저 수락한 기기 우선)은 v1.1 에서 다듬는다.

## 11. 인터넷망 배포 체크리스트

LAN/테일넷은 TURN 없이도 P2P 로 동작한다. **인터넷(모바일 LTE·타사 망)** 에서 안정적으로 쓰려면 아래가 필요하다.

### 앱(서버) 쪽

- [ ] **HTTPS 공개 도메인** — 마이크·카메라(`getUserMedia`)는 secure context 에서만 동작한다(Coolify Domains + TLS).
- [ ] `CORS_ORIGINS=https://<도메인>`, `COOKIE_SECURE=true`, `TRUST_PROXY=1` (compose 기본값 확인).
- [ ] `CALL_ENABLED=true`(기본), 영상은 `CALL_VIDEO_ENABLED=true`(기본). 끄면 통화 버튼에서 해당 미디어가 숨는다.
- [ ] `CALL_TURN_URLS` + `CALL_TURN_SECRET` 설정 후 재기동. (URLS 만 넣으면 기동 실패)
- [ ] `GET /api/call/config` 응답에 `iceServers` 두 번째 항목(turn)과 `username`/`credential` 이 보이는지 확인.

### TURN(coturn) 쪽

- [ ] 공인 IP 가 있는 서버(VPS 권장)에서 `docker-compose.turn.yml` 실행(또는 동등 설정).
- [ ] `CALL_TURN_SECRET` 이 앱과 **완전히 동일**.
- [ ] 방화벽/보안그룹: `3478/udp`, `5349/tcp+udp`, `49160-49200/udp` 개방.
- [ ] 호스트가 NAT 뒤면 `--external-ip=<공인>/<사설>` 지정.
- [ ] 제한망 대비 `turns:`(TLS, 5349) 인증서 설정. (`443` 은 앱 프록시와 충돌하지 않게 별도 IP 사용)
- [ ] 서버 시계 동기화(NTP) — 만료 검증 실패 방지.

### 검증

1. 서로 다른 망(예: Wi-Fi ↔ LTE)에서 두 계정으로 음성·영상 통화를 각각 한다.
2. Chrome `chrome://webrtc-internals` → 해당 PeerConnection 의 **selected candidate pair** 가
   `relay` 이거나, P2P 성공 시 `srflx/host` 쌍인지 확인(둘 다 정상). 영상은 `outbound-rtp`/`inbound-rtp` 의
   `bytesSent`/`framesDecoded` 가 증가하는지 본다.
3. TURN 경유가 전혀 안 되면 `/api/call/config` 응답, coturn 로그(`-v`), 보안그룹을 순서대로 확인한다.

### 원격 검증 (SSH 없이)

공인망에서 TURN이 실제로 동작하는지 서버 접속 없이 확인하는 방법:

1. `TCP 3478` 연결 테스트(열려 있으면 호스트 방화벽·보안그룹 통과).
2. **STUN Binding**(UDP 3478) 요청 → `0x0101` 응답이면 UDP 도달.
3. 브라우저(Playwright/Chrome)에서 `RTCPeerConnection` 에 TURN 자격증명을 넣고
   `iceGatheringState=complete` 까지 기다린 뒤 SDP에 **`typ relay` 후보**가 있는지 확인.
   예: `a=candidate … 168.138.33.231 49170 typ relay raddr <내IP>` → 외부 IP/릴레이 포트까지 정상.

### Coolify로 coturn 올리기 (SSH 없이)

Coolify v4 API에는 “Git compose **애플리케이션** 생성”이 없으므로(`/applications/dockercompose` 404),
**서비스(`POST /api/v1/services`, `docker_compose_raw`) + `network_mode: host`** 로 coturn을 올린다.

- 서비스 env: `CALL_TURN_SECRET`, `TURN_EXTERNAL_IP`(예: `168.138.33.231`)
- compose 명령에 `--external-ip=${TURN_EXTERNAL_IP}` (Oracle Cloud처럼 1:1 NAT인 경우 필수)
- `--listening-port=3478`, `--min-port=49160 --max-port=49200`, 사설대역 `--denied-peer-ip`
- 방화벽: **호스트(ufw/nftables)** 와 **Oracle Security List/NSG** 양쪽에서
  `3478/udp`, `3478/tcp`(검증용), `49160-49200/udp` 를 열어야 한다.
  443/8000은 열리는데 3478만 막히면 **호스트 방화벽**일 가능성이 크다.


### 흔한 실패 원인

| 증상 | 원인 |
|---|---|
| 통화 버튼은 뜨는데 연결 실패 | TURN 미설정 + 양쪽 NAT/모바일망 → `relay` 후보 없음 |
| `/api/call/config` 500 | `CALL_TURN_URLS` 만 설정(시크릿 누락) → 기동 실패 로그 확인 |
| TURN 자격증명 401 | `CALL_TURN_SECRET` 불일치, 서버 시계 오차, coturn `--use-auth-secret` 누락 |
| 한쪽만 소리 안 들림 | 마이크 권한 거부 또는 음소거 상태, 오디오 출력 기기 설정 |
| 마이크 권한 팝업이 안 뜸 | HTTP 접속(비 secure context) 또는 브라우저 정책 |
| 안드로이드 앱에서 마이크가 안 됨 | 매니페스트의 `RECORD_AUDIO`/런타임 권한 확인(이 문서 기준 최신 APK 재설치), WebView 권한 프롬프트 허용 |
| 모바일 브라우저에서 스피커로만 들림 | iOS 는 최신 Safari(iOS 17+)에서 수화부 라우팅, 안드로이드 Chrome 은 웹 API 미지원 → 네이티브 앱/헤드셋 사용 |

