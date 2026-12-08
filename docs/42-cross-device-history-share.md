# 기기 간 이력 공유 (새 기기에서 과거 메시지 읽기)

## 1. 개요

새 기기(브라우저)는 **생기기 전 메시지의 봉투가 없어** 과거 이력을 복호화할 수 없다(불변식 43).
이 옵션(계정 단위, **기본 꺼짐**)을 켜면, 이력을 풀 수 있는 **내 다른 활성 기기**가 콘텐츠 키를
새 기기의 정적 공개키로 다시 포장해 **봉투만 추가**한다. 서버는 평문·콘텐츠 키를 모른다.

## 2. 동작

| # | 주체 | 동작 |
|---|---|---|
| 1 | 새 기기 | 읽을 수 없는 메시지가 있으면 `POST /api/conversations/:id/history-sync` 로 내 다른 기기에 요청(키 없음) |
| 2 | 서버 | 같은 계정의 **다른 기기 연결**에 WS `history.sync` 만 중계(저장 없음) |
| 3 | 다른 기기 | `GET /api/conversations/:id/history-gaps` 로 공유 대상 조회(내 봉투 보유 & 내 다른 기기 봉투 없음) |
| 4 | 다른 기기 | v1/v2 봉투에서 콘텐츠 키를 꺼내 대상 기기 공개키로 **v1 재포장** → `POST .../messages/:id/device-keys` |
| 5 | 서버 | 봉투 저장(같은 사용자·활성 기기만, 중복 무시) 후 WS `message.keys.shared` |
| 6 | 새 기기 | 메시지 목록 재조회·복호화, 복호화 캐시 무효화 |

- WS 프레임: `history.sync {conversationId}`, `message.keys.shared {conversationId, messageIds}`
- 새 기기 자동 요청은 15초, 공유 수행은 대화별 10초 스로틀로 제한한다.

## 3. 범위·제한

- **1:1 대화의 전체 이력**(상대가 보낸 메시지 포함)을 공유한다.
- **한 번 보기** 메시지는 공유하지 않는다(열람 시 서버 삭제 규칙 유지).
- **그룹(sender-key) 메시지는 미지원**: 기기별 봉투가 아니라 sender key 체인으로 암호화되어
  별도 프로토콜(체인 키 이전)이 필요하다.
- 새 기기가 읽을 수 없는 상태에서만 요청하므로, **다른 기기가 온라인**이어야 동기화된다.
- 1회 최대 200건을 공유하고, 그 이상은 "다시 요청" 또는 대화 재진입 시 이어진다.
- 이미 봉투가 있는 메시지는 다시 만들지 않는다(멱등).

## 4. API

| 메서드 | 경로 | 설명 |
|---|---|---|
| PUT | `/api/auth/history-sharing` | `{ enabled }` — 계정 옵션(기본 꺼짐). 세션+CSRF |
| POST | `/api/conversations/:id/history-sync` | 다른 기기에 공유 요청. `202 {requested:true}` |
| GET | `/api/conversations/:id/history-gaps?before=&limit=` | `{ gaps: [{ message, missingDevices }], nextCursor }` |
| POST | `/api/conversations/:id/messages/:messageId/device-keys` | `{ envelopes: [{ deviceId, ephemeralPublicKey, wrappedKey, wrapNonce }] }` (v1 전용, 최대 20) |

- 오류: `HISTORY_SHARING_DISABLED`(403), `INVALID_TARGET_DEVICE`(403), `NOT_DECRYPTABLE`(403),
  `HISTORY_SHARING_VIEW_ONCE`(400), `HISTORY_SHARING_SENDER_KEY`(400), `MESSAGE_NOT_FOUND`(404),
  `INVALID_CURSOR`(400)
- `/api/auth/me`·로그인·가입·복구 응답에 `historySharingEnabled` 가 포함된다.

## 5. 보안

- 서버는 콘텐츠 키·평문을 받지 않는다(봉투는 **대상 기기 공개키**로만 포장).
- 봉투 대상은 **같은 사용자의 활성 기기**로 제한한다(다른 사용자 확대 금지).
- 요청자는 해당 메시지의 봉투를 보유해야 한다(복호화 가능 증명).
- 봉투는 v1(정적)만 허용하고 크기 상한을 두며, 기존 봉투는 덮어쓰지 않는다(`onConflictDoNothing`).
- 한 번 보기·sender-key 메시지는 거부한다.
- 옵션은 계정 메타데이터(`users.share_history_across_devices`)이며 **기본 꺼짐**이다.

## 6. 코드

| 위치 | 역할 |
|---|---|
| `src/services/historyShare.ts` | 옵션 저장, 공유 갭 조회, 봉투 추가(검증·멱등) |
| `src/routes/auth.ts` | `PUT /api/auth/history-sharing`, `me` 응답 필드 |
| `src/routes/conversations.ts` | `history-sync`, `history-gaps`, `device-keys` |
| `src/realtime/bus.ts`·`ws.ts` | `history.sync`·`message.keys.shared` 중계(같은 사용자 기기) |
| `client/src/lib/crypto/envelope.ts` | `exportMessageContentKey`, `wrapContentKeyForDevice` |
| `client/src/lib/historyShare.ts` | 갭 조회·재포장·업로드 루프(최대 200건) |
| `client/src/realtime.tsx` | WS 이벤트 처리(요청 수행/캐시 무효화) |
| `client/src/components/ChatView.tsx` | 읽을 수 없는 메시지 배너·자동 요청·다시 요청 |
| `client/src/pages/DevicesPage.tsx` | 기기 관리의 옵션 토글 |
| `drizzle/postgres-migrations/0045_*.sql` | `users.share_history_across_devices` (기본 false) |

## 7. 한계

- 옵션은 사용자가 직접 켜야 한다. 서버 운영자가 대신 복호화할 수는 없다.
- 새 기기에서 과거 이력을 읽게 되면 그 기기의 키가 유출될 때 해당 이력도 함께 노출된다.
- 다른 기기가 온라인일 때만 동기화되며, 대량 이력은 여러 번 나눠 진행된다.
- 그룹 이력 공유는 후속 범위다.

## 8. 테스트

- 서버 `test/api-history-share.test.ts`: 기본 꺼짐·CSRF, 상대 메시지 포함 전체 이력 공유(새 기기 복호화),
  내 기기로만 제한(다른 사용자 기기 403), 멱등, 한 번 보기 400
- 클라이언트 `client/src/lib/crypto.test.ts`: 콘텐츠 키 추출→대상 기기 재포장→복호화 왕복
- 클라이언트 `client/src/lib/historyShare.test.ts`: 갭 조회→재포장→업로드 루프(fetch 스텁), 공유 대상 없음
- 테스트 지원: `test/support/crypto.ts` 의 `encryptMessageWithKey`·`wrapContentKeyForDevice`(테스트 전용)
- 브라우저 E2E는 미포함(두 기기 동시 로그인 시나리오는 수동 검증 권장)
