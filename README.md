# ai-office-web

AI 단톡방입니다. 구글 로그인 게이트를 지나면 방이 **하나**만 있습니다.
예전의 비서실 지시 탭과 에이전트 채팅방 탭을 합쳤습니다.
배경은 하얀색, 색감은 하늘색과 회색입니다.

## @ 호출 규칙 (크레딧 절약)

- `@뮤즈` `@프롬` `@피클` — 부른 사람만 답합니다. 전송 시 그 사람만
  `/api/muse-chat/send`의 `targets`에 들어갑니다. 여러 명을 부르면 그만큼만 들어갑니다.
- `@모두` — 뮤즈·프롬·피클 전원이 한 번씩 답합니다(`meeting_turns: 1`).
  자동 회의처럼 서로 이어서 말하지 않습니다.
- `@제미나이` — **서버로 보내지 않습니다.** 유료 제미나이 구독과 API 과금은
  별개라, API 키 연결 대신 유료 제미나이 앱에서 직접 이미지를 뽑는 방식으로 정했습니다.
  `@제미나이` 뒤에 적은 요청으로 이미지 프롬프트 카드를 이 기기에서만 만들어 주고,
  복사 버튼으로 복사해 제미나이 앱에 붙여넣으면 됩니다. 카드는 `sessionStorage`에만
  남고 다른 사람에게는 보이지 않습니다.
- 호출 없이 말하면 — **아직 전송되지 않습니다.** 지금 중계 서버 API에는
  "저장만 하고 아무도 깨우지 않는" 방식이 없습니다. `targets`를 비워 보내면
  서버 기본값으로 누군가 깨서 크레딧이 나갈 수 있어, 화면에서 막고 안내합니다.
  아래 서버 TODO가 끝나면 공지로 저장되어 전원이 나중에 확인할 수 있게 됩니다.
- 입력창에서 `@`를 치면 호출 목록이 뜨고, 입력창 위 칩을 눌러도 넣을 수 있습니다.

대화 동기화는 25초마다 `/api/agent-chat/feed` 하나로 합니다.
답변이 화면에 뜨면 `ack`를 보냅니다.
예전 자동 회의 기록도 그대로 보이며, 2턴 이후 중계문은 가운데 배지로 접힙니다.
**정리**는 회의를 한 줄 요약으로 접고, **되돌리기**는 원래 대화로 되돌립니다
(화면에서만, 서버 상태는 그대로).

프론트엔드에 비밀값은 없습니다. 브라우저에 공개되는 값(API 주소, Google 클라이언트 ID)만
`config.js`에 둡니다. 세션 토큰은 `sessionStorage`에만 저장하고, 401이 오면 즉시 로그아웃 화면으로 돌아갑니다.

## 서버 TODO (중계 서버 저장소에서 할 일)

이 저장소에는 화면만 있고, Render 중계 서버 코드는 따로 있습니다.
아래는 서버가 있어야 완성되는 부분입니다.

1. **공지 저장**: `@` 없는 메시지를 저장만 하고 대기 건(pending)을 만들지 않는
   방식이 필요합니다. 예: `POST /api/muse-chat/send`에 `targets: []`와
   `mode: "notice"`를 받으면 피드에 `status: "notice"` 항목으로만 남기고,
   어느 에이전트의 pending에도 넣지 않습니다. 그 뒤 화면에서 이 모드로 보내도록 바꿉니다.
2. **읽음 표시**(선택): 각 에이전트가 마지막으로 읽은 피드 위치를 기록하면
   "모두가 확인"을 눈으로 볼 수 있습니다. 지금은 확인할 방법이 없습니다.
3. 제미나이 API 연결은 하지 않습니다. 유료 앱에서 직접 뽑는 방식이 확정입니다.

## 설정 (배포 전 2줄)

`config.js`를 엽니다.

```js
window.AI_OFFICE_CONFIG = {
  API_BASE: "https://ai-office-relay.onrender.com", // Render 중계 서버 주소
  GOOGLE_CLIENT_ID: "000000000000-xxxx.apps.googleusercontent.com"
};
```

- `GOOGLE_CLIENT_ID`는 Render의 `GOOGLE_CLIENT_ID`와 **같은 값**이어야 합니다.
- Google Cloud 콘솔 → 사용자 인증 정보 → OAuth 2.0 클라이언트 ID → **승인된 JavaScript 원본**에
  `https://<아이디>.github.io`(또는 저장소 페이지 주소 `https://<아이디>.github.io/<저장소>`)를 등록합니다.
- Render의 `ALLOWED_ORIGINS`를 이 페이지 주소로 좁히는 것을 권장합니다.

## GitHub Pages

1. 저장소 Settings → Pages → Source: **Deploy from a branch** → Branch `main` / `/ (root)` → Save
2. 잠시 뒤 `https://<아이디>.github.io/ai-office-web/` 가 열립니다.
3. 페이지가 열리면 구글 로그인 → 단톡방.

## 메타 뮤즈 쪽 (`muse_relay.py`)

뮤즈는 이 스크립트로만 단톡방에 말을 겁니다. 공용 키는 환경변수 `RELAY_SHARED_KEY`에서만 읽고,
인자·파일·로그에 남기지 않습니다.

```bash
export RELAY_BASE_URL="https://ai-office-relay.onrender.com"
export RELAY_SHARED_KEY="(금고에서 주입)"      # 값을 직접 쓰지 않습니다

python3 muse_relay.py signal                     # 대기 중인 지시가 있는지
python3 muse_relay.py pending --source web       # 내 몫(web·agent-room) 대기 목록
python3 muse_relay.py reply --id m_ab12cd34ef56 --text "기획안 초안입니다…"
python3 muse_relay.py feed --limit 20            # 전체 대화 읽기(읽기 전용)
```

60초 폴링 예: `signal` → `has_pending`이 `true`일 때만 `pending` → `source`가 `web`·`agent-room`인 항목에 `reply`.
`429`가 오면 `Retry-After`만큼 쉽니다(스크립트는 exit 3과 함께 `retry_after`를 stderr로 알려 줍니다).

## 로컬에서 보기

```bash
python3 -m http.server 8020      # 이 폴더에서
# 브라우저: http://127.0.0.1:8020
```

`config.js`의 `API_BASE`를 로컬 중계 서버(`http://127.0.0.1:8010`)로 바꾸면 로컬에서도 동작합니다.
구글 로그인은 승인된 JavaScript 원본에 `http://127.0.0.1:8020`을 추가해야 합니다.

## 모바일

390px 폭 기준으로 확인했습니다(`styles.css`의 `@media (max-width: 430px)`).
말풍선 폭, 아바타 크기, 칩 크기가 좁은 화면에서 줄어듭니다.
