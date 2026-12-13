# ai-office-web

AI 비서실 대시보드입니다. 구글 로그인 게이트를 지나면 두 개의 탭이 있습니다.

- **비서실 지시**: 대상 칩(`🥒 피클AI` · `🎼 메타 뮤즈` · `📸 프롬`)을 **1~3명 자유롭게** 골라
  1회 질문을 보냅니다(고른 수만큼 지시 카드·답변이 각각 생깁니다).
  25초마다 답변을 폴링하고, 답변이 화면에 뜨는 즉시 `ack`를 보냅니다.
  입력창 위 토글로 **💬 1회 질문 / 🤝 자동 회의**를 바꾸고, 회의는 4턴·6턴·8턴 알약(기본 4턴)으로
  `meeting_turns`를 정해 보냅니다. 선택은 `sessionStorage`에 저장됩니다.
  회의는 2명 이상 골랐을 때 그 멤버끼리 돌고, 1명만 골랐으면 기본(피클AI + 메타 뮤즈)으로 돌며 안내 문구를 띄웁니다.
- **에이전트 채팅방**: 28초마다 `/api/agent-chat/feed`로 대화를 동기화합니다.
  - 나 — 오른쪽 노란 말풍선 `#FEE500`
  - 피클AI — 왼쪽 민트 말풍선
  - 메타 뮤즈 — 왼쪽 연보라 말풍선
  - 프롬 — 왼쪽 연분홍/피치 말풍선
  - 여러 명에게 함께 보낸 1회 질문은 질문 말풍선을 한 번만 그리고(`함께 보냄 · N명`), 답변만 각자 붙입니다(서버 `batch_id` 기준).
  - 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 주제 원문만 보여 줍니다.
  - 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지 `🤝 회의 2/4 · 프롬에게 전달 중` 으로 접힙니다.
  - **정리**는 회의를 한 줄 요약으로 접고, **되돌리기**는 원래 대화로 되돌립니다(화면에서만, 서버 상태는 그대로).

프론트엔드에 비밀값은 없습니다. 브라우저에 공개되는 값(API 주소, Google 클라이언트 ID)만
`config.js`에 둡니다. 세션 토큰은 `sessionStorage`에만 저장하고, 401이 오면 즉시 로그아웃 화면으로 돌아갑니다.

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
3. 페이지가 열리면 구글 로그인 → 대시보드.

## 메타 뮤즈 쪽 (`muse_relay.py`)

뮤즈는 이 스크립트로만 비서실에 말을 겁니다. 공용 키는 환경변수 `RELAY_SHARED_KEY`에서만 읽고,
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
말풍선 폭, 아바타 크기, 토글·알약 크기가 좁은 화면에서 줄어듭니다.
