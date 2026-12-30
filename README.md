# youth-deadline-board

청년 인턴 · 지원사업 공고를 마감순으로 정리하는 웹 보드

- 배포 주소 : https://swissweden.github.io/youth-deadline-board/
- 로컬 실행 : 이 폴더에서 `python3 -m http.server 8000` 실행 후 http://localhost:8000 접속 (`data/programs.json`을 fetch하므로 파일 직접 열기 대신 로컬 서버로 연다.)
- GitHub Pages 설정 : 저장소 Settings → Pages → Source를 `Deploy from a branch`, Branch를 `main` / `/ (root)`로 지정해야 위 배포 주소가 열린다.

## 스크립트

외부 패키지 없이 Node.js 내장 기능만 쓴다. 두 스크립트 모두 API 키가 없으면 아무것도 바꾸지 않고 정상 종료한다. (키 값은 로그에 찍지 않는다.)

- `node scripts/fetch-programs.mjs` : 온통청년 청년정책 API에서 인턴·일자리·지원금 공고를 받아 `data/programs.json`에 병합한다. `YOUTHCENTER_API_KEY`가 필요하다.
- `node scripts/verify-with-groq.mjs` : `data/programs.json` 규칙 검사(중복 id·title·URL, ISO 날짜, 빈 URL, 대출 키워드) + Groq 교차 검수. `GROQ_API_KEY`가 필요하고, 결과는 `GITHUB_STEP_SUMMARY`가 있으면 거기에도 남긴다.

## 단계별 계획

- [x] 1단계 : JSON 데이터 기반 D-day 마감 보드 및 GitHub Pages 배포
- [ ] 2단계 : GitHub Actions 스케줄 자동 수집 및 마감 공고 정리 — 수집 스크립트 준비 완료(`scripts/fetch-programs.mjs`), 온통청년 API 키 승인 대기
- [ ] 3단계 : Gemini API 공고 요약 (대상 · 마감일 · 필요 서류) + Groq 교차 검수 — Groq 검수 스크립트 준비 완료(`scripts/verify-with-groq.mjs`, `GROQ_API_KEY` Secret 등록됨) · 워크플로 연결과 Gemini 요약은 연동 준비 중
- [ ] 4단계 : 지역 · 분야 · 나이 필터, 북마크, 마감 알림(Discord · Telegram 웹훅)
- [ ] 5단계 : Playwright 자동 테스트 및 Dependabot · CodeQL 적용
