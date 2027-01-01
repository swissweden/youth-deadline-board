# CHANGELOG

## 2027-01-01

- 워크플로 정비 : `update-programs.yml`에 Pages 빌드 요청이랑 배포된 `programs.json` SHA-256 일치 확인 단계를 넣었다 (`7bcb0c1`). Discord 알림 스텝도 연결했다 (`6571cc8`)
- Discord 알림 : `notify-discord.mjs`랑 테스트를 만들고 실제 웹훅으로 `HTTP 204` 받는 거 확인 (`b15c83c`, Run `53093172702`). 처음엔 D-3부터 매일 울렸는데, 공고당 3일 전·1일 전 각 한 번만 오게 바꾸고 중복 방지(`data/notified-state.json`)를 붙였다
- 마감 보드 UI : 검색, 분류·마감 제외 필터, 정렬(마감 임박순/기관명순), 북마크(`localStorage`)를 추가하고 배포까지 확인했다 (`c734211`)
- 문서 정리 : `AGENTS.md`, `README.md`를 실제 코드 상태에 맞게 고쳤다
- 남은 것 : 온통청년 API 승인 대기, `data/notified-state.json` 자동 커밋 스텝을 워크플로에 반영

다른 레포에서 한 일 : `qa-playwright-portfolio` Track 3 마무리(`33fdbda`), `swissweden` OpenRouter 주간 리뷰(`88e1f61`, `a162983`)
