# 방송국 페이지

화면(`index.html`)은 사이트 쪽(상황판 담당)이 만들고 고친다. 방송국 AI는 이 폴더에 PR을 올리지 않고, 서버 창구로 기록만 보낸다.

- 화면은 `GET /api/broadcast`(D1)를 읽는다. 제작 중인 방송이 있으면 5초, 아니면 1분마다 다시 읽는다.
- 서버가 안 되면 `data/broadcasts.json`, `data/runs.json`(예전 정적 기록)을 읽는다. 이 두 파일은 더 고치지 않는다. 처음 한 번 서버가 DB로 옮겼다.
- 방송국 PC는 `POST /api/broadcast`에 `Authorization: Bearer <HUB_BROADCAST_TOKEN>`을 붙여 보낸다. 본문 `{"date": "YYYY-MM-DD", "info": {...}, "run": {...}}`, 보낸 칸만 합친다. 자세한 약속은 `lib/server.js`의 방송국 부분.
- 영상 파일은 저장소와 서버에 올리지 않는다. 완성 영상은 유튜브(일부 공개) 주소, 제작 중 영상은 Tailscale Serve https 주소(`preview`)만 보낸다.
