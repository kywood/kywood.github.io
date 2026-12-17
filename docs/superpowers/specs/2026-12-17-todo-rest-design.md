# 할 일 목록 (D1 + REST) 설계

## 왜
비서 에이전트(김실장 등)가 wood의 할 일을 안내하고, wood가 "했어"라고 하면 비서가 체크하고 관리한다. 목록의 주인은 비서이고, wood는 상황판에서 본다. 김실장만이 아니라 열쇠를 받은 어떤 에이전트든 REST로 쓸 수 있어야 한다.

## 정한 것
- 저장: D1 표 `todos`, `todo_log`(모든 변경 기록), `todo_rate`(1분 호출 수).
- 열쇠: 비밀값 `HUB_TODO_TOKENS` = `이름:열쇠,이름:열쇠`. 열쇠마다 이름이 있고 기록에 그 이름이 남는다. 한 에이전트를 끊으려면 그 항목만 지운다. 열쇠는 채팅으로 주지 않고 wood가 에이전트 설정의 저장소에 직접 넣는다.
- 기기 암호 쿠키(상황판)는 읽기(GET)만.
- 김실장은 GET/POST만 쓴다고 해서, 고치기·지우기는 PATCH/DELETE와 POST 둘 다 받는다.
- 지우기는 휴지통(deleted_at), 30일 지나면 쓰기 때 정리. `restore`로 되살림.
- 1분에 60번(열쇠마다) 넘으면 429.
- 상황판 "할 일" 화면: 보기 전용, 마감별 묶음(지남/오늘/이번 주/나중/마감 없음/오늘 끝낸 것), 꼬리표 거르기, 누르면 메모와 기록.

## 주소
| 메서드 | 주소 | 하는 일 |
|---|---|---|
| GET | /api/todos | 목록 (status, tag, due_before, q, deleted=1, limit) |
| POST | /api/todos | 추가 |
| GET | /api/todos/summary | 남은 것, 오늘 끝낸 것, 마감 지난 것 (date=YYYY-MM-DD, 기본 오늘 KST) |
| GET | /api/todos/{id} | 하나 + 기록 |
| PATCH 또는 POST | /api/todos/{id} | 고치기 (보낸 칸만) |
| POST | /api/todos/{id}/complete | 끝남 (`{"undo":true}`면 되돌림) |
| DELETE 또는 POST | /api/todos/{id}(/delete) | 휴지통 |
| POST | /api/todos/{id}/restore | 휴지통에서 되살림 |

## 하지 않은 것
- MCP 창구(필요해지면 같은 함수 위에 추가).
- 화면에서 직접 고치기.
