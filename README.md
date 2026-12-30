# youth-deadline-board

청년 인턴 · 지원사업 공고를 마감순으로 정리하는 웹 보드

- 배포 주소 : https://swissweden.github.io/youth-deadline-board/
- 로컬 실행 : 이 폴더에서 `python3 -m http.server 8000` 실행 후 http://localhost:8000 접속 (`data/programs.json`을 fetch하므로 파일 직접 열기 대신 로컬 서버로 연다.)
- GitHub Pages 설정 : 저장소 Settings → Pages → Source를 `Deploy from a branch`, Branch를 `main` / `/ (root)`로 지정해야 위 배포 주소가 열린다.

## 단계별 계획

- [x] 1단계 : JSON 데이터 기반 D-day 마감 보드 및 GitHub Pages 배포
- [ ] 2단계 : GitHub Actions 스케줄 자동 수집 및 마감 공고 정리
- [ ] 3단계 : Gemini API 공고 요약 (대상 · 마감일 · 필요 서류) + Groq 교차 검수
- [ ] 4단계 : 지역 · 분야 · 나이 필터, 북마크, 마감 알림(Discord · Telegram 웹훅)
- [ ] 5단계 : Playwright 자동 테스트 및 Dependabot · CodeQL 적용
