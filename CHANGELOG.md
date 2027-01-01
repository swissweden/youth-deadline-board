# CHANGELOG

## 2027-01-01

- 공공기관 인턴 공고 수집을 잡알리오로 넓힌다 : 온통청년 API 하나로는 개별 공공기관 청년인턴 공고가 다 잡히지 않았다. 그래서 공공데이터포털의 재정경제부 공공기관 채용정보 조회서비스(잡알리오)를 따로 붙이기로 했다. 수집 스크립트는 `scripts/fetch-alio.mjs`, 키는 `DATA_GO_KR_API_KEY`로 둔다. 키가 없으면 건너뛰고 기존 데이터는 건드리지 않는다.
- Discord 알림 기준을 D-3 · D-1로 줄였다 : 처음에는 마감 3일 이내 공고가 매일 울리는 구조라 너무 자주 오면 무시하게 된다. 그래서 공고당 마감 3일 전(D-3), 1일 전(D-1) 각 한 번씩만 보내게 바꿨다. 보낸 기록은 `data/notified-state.json`에 `id|마감일시|D-3` 같은 키로 저장하고, 14일 지난 기록은 자동으로 지운다. 스크립트를 만들고 실제 웹훅으로 `HTTP 204` 받는 것까지 확인했다.
- 마감 보드 UI : 검색은 제목·기관·요약을 다 찾고, 공백으로 띄운 단어는 모두 맞아야 결과에 나온다. 마감된 공고는 기본으로 숨긴다. 북마크는 로그인 없이 쓰는 보드라 브라우저 `localStorage`에 저장한다. 만든 뒤 배포까지 확인했다.
- Pages 배포 확인 : GitHub Actions가 올린 커밋은 Pages 빌드가 안 돌 수 있다. 그래서 커밋 뒤 빌드를 직접 요청하고, 실제 사이트의 `programs.json` 해시가 커밋한 파일과 같아질 때까지 120초까지 확인한다.
- `qa-playwright-portfolio` 로그인 에러 화면 접근성 검사(`A11Y-05`) : 자동 검사 위반은 0건이었지만 `color-contrast`가 수동 검토(`incomplete`) 1건으로 남았다. 자동 통과만 보고 끝내지 않기로 기록해 뒀다. 확인용으로 만들었던 임시 브랜치 `test/verify-gemini-summary`는 정리했다.
- `swissweden` 주간 리뷰 모델 : `openrouter/free`와 `glm-5.3:free`는 추론 토큰만 나오고 본문이 비었고, `gemma-4` 무료 모델은 `429`가 났다. 그래서 추론을 끌 수 있는 `particle-ai/particle-1:free`로 정하고 `reasoning` 설정을 껐다.
- 남은 것 : 온통청년 API 승인 대기, `update-programs.yml`에 잡알리오 수집 스텝과 `DATA_GO_KR_API_KEY` Secret 등록

## 2026-12-30

- 보드 방향 : 대출 항목은 빼고 인턴·지원사업 위주로만 모은다.
- Groq 검수 : 규칙 검사(중복, 날짜, 빈 URL, 대출 키워드)는 위반이 있으면 커밋을 막고, Groq은 그 뒤 의미적 이상 징후만 보조로 본다. `llama-3.3-70b-versatile` 종료로 `openai/gpt-oss-120b`를 쓴다.
- AI 실패 요약(`qa-playwright-portfolio`) : 테스트가 실패할 때만 돌고, 비밀값을 가린 뒤 허용한 필드만 보낸다. `gemini-2.5-flash` 신규 제공 중단으로 `gemini-3.5-flash-lite`를 쓴다.
