# youth-deadline-board

청년 인턴 · 지원사업 공고를 마감순으로 정리하는 웹 보드

- 배포 주소 : https://swissweden.github.io/youth-deadline-board/
- 로컬 실행 : 이 폴더에서 `python3 -m http.server 8000` 실행 후 http://localhost:8000 접속 (`data/programs.json`을 fetch하므로 파일 직접 열기 대신 로컬 서버로 연다.)
- GitHub Pages 설정 : 저장소 Settings → Pages → Source를 `Deploy from a branch`, Branch를 `main` / `/ (root)`로 지정해야 위 배포 주소가 열린다.

## 스크립트

외부 패키지 없이 Node.js 내장 기능만 쓴다. 키 값은 로그에 찍지 않는다.

- `node scripts/fetch-programs.mjs` : 온통청년 청년정책 API에서 인턴·일자리·지원금 공고를 받아 `data/programs.json`에 병합한다. `YOUTHCENTER_ENABLED`가 `'true'`일 때만 운영 모드로 동작한다.
  - 준비 모드 (`YOUTHCENTER_ENABLED`가 `'true'` 아님) : `SKIPPED (승인 대기)`를 출력하고 exit 0으로 끝난다. 파일을 바꾸지 않는다.
  - 운영 모드 (`YOUTHCENTER_ENABLED='true'`) : `YOUTHCENTER_API_KEY`가 비어 있으면 `FAILED`와 함께 exit 1로 실패한다. 응답이 비었거나, 구조가 깨졌거나, 선언 건수보다 적게 받았거나, 후보 데이터 검증(필수 필드·날짜·중복·비정상 감소)에 실패하면 기존 `data/programs.json`을 그대로 두고 exit 1로 실패한다. 후보는 메모리에서 먼저 만들고 검증한 뒤 임시 파일을 거쳐 원자적으로 교체한다.
  - 정상 수집 결과는 `UNCHANGED`(변경 없음) 또는 `UPDATED`(병합 반영)로 출력한다.
- `node scripts/verify-with-groq.mjs` : `data/programs.json` 규칙 검사(중복 id·title·URL, ISO 날짜와 날짜 순서, 빈 URL, 대출 키워드)는 항상 실행하고, 위반이 있으면 exit 1로 커밋을 막는다. 이어서 `GROQ_API_KEY`가 있고 `AI_ENABLED`가 `'false'`가 아니면 Groq으로 LLM 기반 의미적 이상 징후 보조 검수(JSON 데이터 자체만 읽는 참고용이라 사실 검증이 아니다)를 실행한다. Groq에는 허용 목록 필드만 마스킹해 보내고(URL 쿼리스트링·토큰 패턴 가림), 호출이 실패하면 경고와 대체 메시지만 남기고 exit 0을 유지한다. 결과는 `GITHUB_STEP_SUMMARY`가 있으면 거기에도 남긴다.
  - 환경변수 : `GROQ_MODEL` (기본 `openai/gpt-oss-120b`), `AI_ENABLED` (`'false'`면 AI 호출 생략)
  - 오류 처리 : `400/401/403/404` 등 영구 오류는 재시도하지 않고, `429/500/502/503/504`와 네트워크·시간 초과만 최대 2회 제한적으로 재시도한다.

## 단계별 계획

- [x] 1단계 : JSON 데이터 기반 D-day 마감 보드 및 GitHub Pages 배포
- [ ] 2단계 : GitHub Actions 스케줄 자동 수집 및 마감 공고 정리 — 수집 스크립트 준비 완료(`scripts/fetch-programs.mjs`), 온통청년 API 키 승인 대기
- [ ] 3단계 : Gemini API 공고 요약 (대상 · 마감일 · 필요 서류) + Groq LLM 기반 의미적 이상 징후 보조 검수 — Groq 검수 스크립트 준비 완료(`scripts/verify-with-groq.mjs`, `GROQ_API_KEY` Secret 등록됨) · 워크플로 연결과 Gemini 요약은 연동 준비 중
- [ ] 4단계 : 지역 · 분야 · 나이 필터, 북마크, 마감 알림(Discord · Telegram 웹훅)
- [ ] 5단계 : Playwright 자동 테스트 및 Dependabot · CodeQL 적용
