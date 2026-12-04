# 좌측 대화 목록 접기 · 상대 기기 이름 표시

## 1. 좌측 대화 목록 접기

데스크톱(md 이상)에서 대화 목록을 접어 채팅 영역을 넓게 쓸 수 있습니다.

| 항목 | 결정 |
|---|---|
| 접기 버튼 | 사이드바 헤더 우측(연결 표시 옆)의 **패널 접기 아이콘** |
| 접힌 상태 | 사이드바가 폭 48px 레일로 줄고 **펼치기 아이콘**만 남는다 |
| 펼치기 | 레일의 아이콘 클릭 |
| 저장 위치 | `localStorage["onemoments:sidebarCollapsed:<userId>"]` — `"1"` / `"0"` |
| 적용 범위 | 접기 상태는 **내 브라우저에만** 저장. 서버·다른 기기와 동기화하지 않는다 |
| 모바일 | 적용하지 않는다(기존처럼 목록 전체 화면 → 대화 선택 시 채팅 전체 화면) |
| 로그아웃 | 상태를 지우지 않는다(같은 계정으로 다시 로그인하면 유지) |

구현: `client/src/lib/sidebarLayout.ts` (`loadSidebarCollapsed` / `saveSidebarCollapsed`),
`client/src/pages/ChatPage.tsx`(`ChatShell` 레이아웃), `client/src/components/ConversationSidebar.tsx`(접기 버튼).

> 접기 상태는 평문 로컬 값입니다. 화면 구성만 바꾸며 메시지·키와 무관합니다.

## 2. 상대 기기 이름 표시

"어느 기기에서 로그인해 보냈는지"를 알 수 있도록 **1:1 대화의 상대 메시지**에 기기 이름을 함께
표시합니다. 같은 계정의 다른 기기 이름 표시(`내 {기기}`)와 같은 자리(시각 줄)에 붙습니다.

| 항목 | 결정 |
|---|---|
| 표시 위치 | 말풍선 하단 시각 줄 — `오후 3:21 · 상대 Bob phone` |
| 표시 범위 | **1:1 대화만.** 그룹은 메시지마다 붙으면 과해 제외 |
| 데이터 출처 | `GET /api/conversations/:conversationId/devices` (참여자 전용) |
| 서버 노출 필드 | 활성 기기의 `id`·`userId`·**`name`**·**`platform`**·공개키·prekey 정보 |
| 서버 비노출 | 세션·개인키·`idleTimeoutSeconds`·`idleTimeoutDisabled`·`lastSeenAt`·`revokedAt` |
| 폐기된 기기 | 목록에 없으므로 `상대 기기`로 표시 |
| 로딩 전 | 라벨을 숨긴다(잘못된 대체 문구가 깜빡이지 않게) |
| 갱신 | 60초마다 기기 목록 재조회 |

### 프라이버시·한계

- 기기 이름은 **클라이언트가 신고한 메타데이터**입니다. 사용자 지정 별명을 포함하므로 위조될 수
  있고, **암호화 대상이 아닙니다**(서버가 값을 알고, 대화 참여자에게 그대로 내려갑니다).
- 메시지 평문·키는 지금처럼 암호문 안에만 있고, 서버는 복호화 경로를 갖지 않습니다.
- 상대가 기기 이름을 지우거나 바꾸면 이후 조회부터 그 값이 보입니다(과거 메시지의 기기 ID는 유지).
- 상대가 기기를 폐기하면 해당 기기의 이름은 더 이상 보이지 않습니다.
- 기기 이름 노출 범위는 **대화 참여자**로 제한합니다(비참여자는 `404 CONVERSATION_NOT_FOUND`).

## 3. 테스트

- `client/src/lib/sidebarLayout.test.ts` — 계정별 접기 상태 저장/조회, localStorage 없을 때 무동작
- `test/api-platform.test.ts` — 참여자가 상대 기기 `name`·`platform`을 받고, 소유자 전용 필드는
  내려가지 않으며, 비참여자는 404
- `client/src/lib/i18n.test.ts` — `sidebar.collapse` / `sidebar.expand` / `chat.peerDevice` /
  `chat.peerOtherDevice` 키의 한국어·영어 사전 일치
