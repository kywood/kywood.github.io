# 방송국 페이지

`index.html` 이 `data/` 의 JSON 두 개를 읽어 화면을 그린다. 서버 없이 도는 정적 파일만 있다.

## 새 방송 추가 (이슈 → 브랜치 → PR)

`data/broadcasts.json` 의 `broadcasts` 에 한 줄 더한다. 순서는 상관없다 (날짜 최신순으로 보인다).

```json
{"date": "2026-12-17", "title": "AI 9시 뉴스 · 12월 17일", "youtube": "https://youtu.be/영상ID"}
```

- `youtube`: 유튜브 "일부 공개" 영상 주소. "비공개"는 사이트에서 재생되지 않는다. 비워 두면 "아직 유튜브에 올라가지 않았어요"로 보인다.
- `headlines` (선택): 소식 제목 목록.
- `preview` (선택): 제작 중 영상의 Tailscale Serve https 주소. 유튜브 주소가 없을 때만 보인다. Funnel 은 켜지 않는다.

## 제작 기록

`data/runs.json` 의 `runs` 에 날짜별로 단계, 걸린 시간을 둔다. 컴퓨터 이름, 경로, 키 같은 값은 넣지 않는다.

영상 파일은 저장소에 올리지 않는다.
