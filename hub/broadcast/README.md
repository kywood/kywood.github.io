# 방송국 페이지

화면(`index.html`)은 사이트 쪽(상황판 담당)이 만들고 고친다. 방송국 AI는 이 폴더에 PR을 올리지 않고, 서버 창구로 기록만 보낸다.

- 화면은 `GET /api/broadcast`(D1)를 읽는다. 제작 중인 방송이 있으면 5초, 아니면 1분마다 다시 읽는다.
- 서버가 안 되면 `data/broadcasts.json`, `data/runs.json`(예전 정적 기록)을 읽는다. 이 두 파일은 더 고치지 않는다. 처음 한 번 서버가 DB로 옮겼다.
- 방송국 PC는 `POST /api/broadcast`에 `Authorization: Bearer <HUB_BROADCAST_TOKEN>`을 붙여 보낸다. 본문 `{"date": "YYYY-MM-DD", "info": {...}, "run": {...}}`, 보낸 칸만 합친다. 자세한 약속은 `lib/server.js`의 방송국 부분.
- 하루 여러 편: 본문 맨 위에 `show`(편 이름표, 소문자·숫자 10자, 기본 `news`). 저장 키는 뉴스면 날짜, 다른 편이면 `날짜-show`(예: `2026-12-17-gitrank`). 화면은 그날 편을 탭으로 보여 준다. 새 편은 `info.show_name`으로 화면 이름을 정한다.
- 같은 편 여러 판: 본문 맨 위 `version`. `"new"`면 서버가 다음 판 번호를 만들어 응답 `{"ok":true,"version":3}`으로 주고, 숫자면 그 판, 빼면 최신 판에 덮어쓰기. 편마다 최근 10판. 조회의 방송마다 `version`(최신 판 번호)과, 판이 둘 이상이면 `versions`.
- 유튜브 공개 범위: `info.visibility`에 `public`(공개) 또는 `unlisted`(일부 공개). 화면 유튜브 칸에 그대로 보이고, 없으면 "유튜브에 올림".
- 쇼츠: POST 맨 위 `short`(한 번에 하나, `id`로 덮어쓰기, `remove: true`면 빼기)로 받아 그 편·판의 `info.shorts`에 쌓는다(편·판마다 30개). 쇼츠 하나는 날짜 + show + version + id로 구분. 새 판은 쇼츠 없이 시작. 화면은 본편 아래 쇼츠 줄(세로 카드, 누르면 세로 재생). 본편과 상관없는 독립 쇼츠는 `show: "shorts"` 편으로 받고, 화면에서 본편·제작 순서 없이 쇼츠 줄만 있는 "쇼츠" 탭(맨 뒤)으로 보인다.
- 매일 방송의 영상 파일은 저장소와 서버에 올리지 않는다(다큐제작실은 아래처럼 비공개 R2에 둔다). 완성 영상은 유튜브(일부 공개) 주소, 제작 중 영상은 Tailscale Serve https 주소(`preview`)만 보낸다.
- 만든 모델: `info.models`에 `[{role, name}]`(12개까지, 통째로 바뀜, 새 판은 이어받음). 화면 오른쪽 "만든 모델" 칸, 판이 여럿이면 "N판 기준".
- 배경·앵커(`library/`): 이름과 편별 조합은 이 페이지가 원본(`POST /api/broadcast/catalog`, 기기 암호), 그림과 항목은 방송국 PC가 원본. PC는 보기용 그림(`PUT /api/broadcast/asset/lib/bg/{배경}`, `/lib/outfit/{앵커}.{의상}`, 400KB까지)과 목록(`PUT /api/broadcast/catalog`, 100KB까지, 답의 `missing`은 아직 없는 그림)을 보낸다. PC가 보낸 이름·조합은 사이트에서 정하지 않은 것에만 쓴다. 읽기 `GET /api/broadcast/catalog`는 공개이고, 방송국은 제작을 시작할 때 `casting`을 읽어 그대로 만든다(`null`이면 원래 방식). 검사는 `lib/catalog.js`.
- 이 편의 배경·앵커: `info.studio.look`에 `{bg, bg_name, anchor, anchor_name, outfit, outfit_name}`. 제작 화면 오른쪽 칸에 보인다.
- 다큐제작실(`docu/`): 주제 하나를 단계별 대본 → 시안 → 영상 → 이어 붙이기 → 유튜브로 만든다. 보기·고치기·시키기는 기기 암호, 공개로 읽히는 주소는 없다. 방송국 PC는 `POST /api/docu/next`(본문 `{}` 또는 `{"tasks": ["script"]}`)에 25초까지 연결해 두고 할 일을 하나씩 받아 `POST /api/docu/jobs/{job}/report`로 돌려준다. 받은 뒤 1분 안에 첫 소식, 그 뒤 20분 안에 다음 소식이 없으면 같은 일을 다시 내보낸다. 시안·영상·이어 붙이기는 "아침 방송 뒤"(다음 05:10 KST)나 정한 날짜와 시간으로 미룰 수 있고, 그때부터 나간다. 방송국은 매일 방송을 만드는 동안 `/next`를 부르지 않는다(대본만 받는 연결은 예외). 단계 영상이 모두 나오면 통과 없이 서버가 이어 붙이기(`final`)를 저절로 시키고, 유튜브 올리기만 사람이 누른다. 첫 완성본이 나오면 제목·더보기·고정 댓글·카드를 쓰는 일(`meta`)이 나가고, 이 일은 `tasks`에 `meta`를 적은 연결에만 준다. 올리기 단추는 `tasks`에 `upload`를 적은 연결이 하루 안에 있었을 때만 눌리고, 화면에 보이던 글이 그대로 `upload`로 나간다. 댓글 고정과 카드는 유튜브 API에 없어 올린 뒤 사람이 바로가기로 한다. 시안 그림은 `PUT /api/docu/jobs/{job}/pics/{단계}?rev=`(400KB까지). 부분 영상과 완성본은 `PUT .../clips/{단계}?rev=`, `PUT .../final?rev=`(MP4, 95MB까지)로 보낸 뒤 `{"seconds"}`로 보고한다. 단계 영상은 마지막 장면에서 확인한 것을 `used`(`anchor`, `bg`, `say`, `pics_seen`. 모르는 칸은 뺀다)로 같이 보내고, 화면은 지금 설정과 다른 곳을 보여 준다. 영상을 만들며 장면을 다시 짰으면 그 일의 `rev`로 시안 그림도 다시 보낼 수 있다. 비공개 R2 버킷(바인딩 `DOCU_VIDEO`)에 두고 같은 주소의 `GET`을 기기 암호나 방송국 열쇠로만 연다. 다시 만들면 앞의 영상을 지우고, 나머지는 버킷의 수명 규칙이 30일 뒤 지운다. 단계는 사이트가 원본이고 나머지 제작 규칙은 `PUT /api/docu/recipes/explainer`. 검사는 `lib/docu.js`.
- 옛 `anchor/`(다이어트 단계)·`set/`(날씨 배경) 페이지는 메뉴에서만 뺐다. 주소와 창구는 그대로 있다.
