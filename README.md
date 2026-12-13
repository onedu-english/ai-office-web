# AI 비서실 웹 (ai-office-web)

피클 AI × 메타 뮤즈가 같이 답하는 **모바일 대시보드**. 정적 파일만 있어 GitHub Pages 에 그대로 올립니다.
로그인은 허용된 구글 계정만 통과하고, 서버와의 통신은 `ai-office-relay` 한 곳으로만 나갑니다.

* 탭 1 **비서실 지시** — 뮤즈/피클 에게 1회 질문, 25초마다 답장 폴링, 표시 즉시 `ack`
* 탭 2 **에이전트 채팅방** — 28초마다 피드 동기화, 3인 말풍선 대화, `🧹 정리`/`↩️ 되돌리기` 는 화면 표시 필터

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 구조 (로그인 게이트 · 탭 2개 · 입력창) |
| `app.js` | GIS 로그인, API 호출, 폴링, 렌더링 (전부 `textContent`) |
| `style.css` | 모바일 우선 스타일 (320~560px) |
| `config.js` | **공개 값 2개만**: `GOOGLE_CLIENT_ID`, `RELAY_BASE_URL` |
| `README.md` | 이 문서 |

## 설정 (배포 전 2줄)

`config.js` 를 열어 값을 채웁니다.

```js
window.APP_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxx.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",
};
```

> ⚠️ `RELAY_SHARED_KEY`, `SESSION_SECRET`, `GITHUB_TOKEN` 같은 비밀값은 **절대 여기에 넣지 않습니다.**
> 이 파일은 GitHub Pages 에 그대로 공개됩니다. 비밀값은 relay 서버의 환경변수에만 둡니다.

### Google Cloud 설정

OAuth 클라이언트 ID(웹 애플리케이션)의 **승인된 JavaScript 원본**에 대시보드 주소를 넣습니다.

* `https://<아이디>.github.io`
* 로컬 테스트: `http://localhost:8080`, `http://127.0.0.1:8080`

relay 의 `ALLOWED_ORIGINS` 에도 같은 출처를 넣어야 CORS 가 통과합니다.

## GitHub Pages 배포

```bash
cd work/ai-office/ai-office-web
git init -b main && git add . && git commit -m "AI 비서실 웹"
git remote add origin https://github.com/<아이디>/ai-office-web.git
git push -u origin main
```

저장소 Settings → Pages → Source `Deploy from a branch` → Branch `main` / `/ (root)` → Save.
주소: `https://<아이디>.github.io/ai-office-web/`

## 화면 규칙

* **3인 구분**: 나(오른쪽 노랑 `#FEE500`), 피클AI(왼쪽 민트), 메타 뮤즈(왼쪽 연보라) — 아바타·이름표·말풍선 색.
* **회의 1턴**은 머리말 `[자동 회의 n/m] 주제:` 를 떼고 주제 원문만 노란 말풍선으로 보여 줍니다.
* **2턴 이후 중계문**은 노란 말풍선 대신 가운데 한 줄 배지:
  `🤝 회의 2/4 · 피클AI에게 전달 중` (답이 오면 `전달 완료`).
* **입력창 위 토글**: `💬 1회 질문` / `🤝 자동 회의`. 회의를 켜면 `4턴`/`6턴`/`8턴` 알약이 나오고(기본 4턴),
  선택값은 `sessionStorage` 에 저장됩니다. 안내 문구·placeholder 도 회의/대상에 따라 바뀝니다.
* **메시지마다** `회의 n/N` 배지, 상태줄은 `다음 답변을 기다려요 · 피클AI (회의 2/4)`.
* **정리/되돌리기**는 서버 기록을 건드리지 않는 화면 필터입니다(중계 배지·회의 머리말만 접음).

## 보안

* **세션 토큰은 `sessionStorage` 에만** 저장합니다(`localStorage`·쿠키 사용 안 함, 탭을 닫으면 사라짐).
* API 가 `401` 을 주면 즉시 로그인 화면으로 돌아가고 세션을 지웁니다.
* 모든 외부 문자열(내 입력·AI 답변·주제)은 `textContent` 로만 넣습니다. `innerHTML` 사용 없음 → XSS 불가.
* `config.js` 에는 공개 값만. 그 외 비밀값은 relay 서버에만.
* 로그인 실패 사유(미허용 계정/구글 장애/시도 초과)를 구분해 안내하되 토큰은 화면에 남기지 않습니다.

## 로컬 확인

정적 서버로 열면 됩니다(파일 직접 열기는 CORS 때문에 권장하지 않음).

```bash
cd work/ai-office/ai-office-web
python -m http.server 8080
# http://localhost:8080
```

확인 항목: 370px 모바일 뷰포트에서 가로 스크롤 없음, 콘솔 에러 0건, 3인 말풍선 색/아바타,
회의 토글·턴 알약·안내 문구, 전송 후 폴링으로 답장 표시와 즉시 `ack`.
