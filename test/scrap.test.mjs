// 일일 보고 스크랩: 서버(lib/scrap.js)와 화면 쪽 항목 이름표(hub/daily/scrap.js).  실행: node --test test/
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {onRequest as api} from '../functions/api/[[path]].js';
import '../hub/daily/scrap.js';

function fakeD1() {
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async (col) => { const r = sql.prepare(q).get(...args); return r == null ? null : col ? r[col] : r; },
    all: async () => ({results: sql.prepare(q).all(...args)}),
    run: async () => { sql.prepare(q).run(...args); return {success: true}; },
    _exec: () => sql.prepare(q).run(...args)
  });
  return {prepare: (q) => stmt(q), batch: async (list) => list.map((s) => s._exec()), _sql: sql};
}
const ORIGIN = 'https://wood-hub.pages.dev';
let env, cookie;
function call(method, body, c = cookie, path = '/api/scraps') {
  const headers = new Headers({'content-type': 'application/json'});
  if (c) headers.set('cookie', c);
  const request = new Request(ORIGIN + path, {method, headers, body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body)});
  return api({request, env, params: {path: path.replace('/api/', '').split('/')}, waitUntil: () => {}});
}
beforeEach(async () => {
  env = {DB: fakeD1(), HUB_PASSWORD: 'pw-123', HUB_DAILY_TOKEN: 'daily', HUB_BROADCAST_TOKEN: 'bc'};
  const r = await call('POST', {password: 'pw-123'}, '', '/api/login');
  cookie = r.headers.get('set-cookie').split(';')[0];
});
const item = (o = {}) => ({key: 'item|1', cat: 1, date: '2026-12-22', title: '제목', body: '설명', url: 'https://example.com/a', ...o});
const list = async () => (await (await call('GET')).json()).scraps;

test('암호 없는 기기는 읽기도 쓰기도 못 한다', async () => {
  for (const [m, b] of [['GET'], ['POST', item()], ['PATCH', {key: 'item|1', memo: 'x'}], ['DELETE', {key: 'item|1'}]]) {
    const r = await call(m, b, '');
    assert.equal(r.status, 401, m);
    assert.equal((await r.json()).error.type, 'hub_locked');
  }
});

test('담으면 그때 글이 그대로 목록에 나온다', async () => {
  assert.equal((await call('POST', item())).status, 200);
  const [x] = await list();
  assert.match(x.created, /^\d{4}-\d\d-\d\dT/);
  delete x.created;
  assert.deepEqual(x, {...item(), memo: ''});
});

test('목록은 최근에 담은 것이 앞', async () => {
  await call('POST', item({key: 'a', created: '2026-12-20T00:00:00.000Z'}));
  await call('POST', item({key: 'b', created: '2026-12-22T00:00:00.000Z'}));
  await call('POST', item({key: 'c', created: '2026-12-21T00:00:00.000Z'}));
  assert.deepEqual((await list()).map((x) => x.key), ['b', 'c', 'a']);
});

test('같은 이름표를 또 담으면 처음 담은 글과 메모를 지킨다', async () => {
  await call('POST', item({memo: '처음'}));
  await call('POST', item({title: '다른 날 제목', memo: ''}));
  const l = await list();
  assert.equal(l.length, 1);
  assert.equal(l[0].title, '제목');
  assert.equal(l[0].memo, '처음');
});

test('메모를 고치고 비울 수 있다', async () => {
  await call('POST', item());
  assert.equal((await call('PATCH', {key: 'item|1', memo: '  나중에 써 보기 '})).status, 200);
  assert.equal((await list())[0].memo, '나중에 써 보기');
  await call('PATCH', {key: 'item|1', memo: ''});
  assert.equal((await list())[0].memo, '');
});

test('없는 스크랩의 메모는 404', async () => {
  assert.equal((await call('PATCH', {key: 'none', memo: 'x'})).status, 404);
});

test('빼면 없어지고, 받은 그대로 다시 담으면 메모와 순서가 돌아온다', async () => {
  await call('POST', item({key: 'a', memo: '메모', created: '2026-12-20T00:00:00.000Z'}));
  await call('POST', item({key: 'b', created: '2026-12-21T00:00:00.000Z'}));
  const a = (await list())[1];
  assert.equal((await call('DELETE', {key: 'a'})).status, 200);
  assert.deepEqual((await list()).map((x) => x.key), ['b']);
  await call('POST', a);
  assert.deepEqual((await list())[1], a);
});

test('잘못된 값은 400으로 막는다', async () => {
  const bad = [item({key: ''}), item({key: 'k'.repeat(601)}), item({cat: 0}), item({cat: '1'}), item({date: '2026-02-30'}), item({title: ' '}), item({title: 'x'.repeat(501)}),
    item({body: 'x'.repeat(6001)}), item({body: 3}), item({memo: 'x'.repeat(201)}), item({url: 'javascript:alert(1)'}), item({url: 'http://['}), item({created: '어제'}), '[]', '{', 'null'];
  for (const b of bad) assert.equal((await call('POST', b)).status, 400, JSON.stringify(b).slice(0, 80));
  await call('POST', item());
  assert.equal((await call('PATCH', {key: 'item|1', memo: 'x'.repeat(201)})).status, 400);
  assert.equal((await call('PATCH', {key: 'item|1'})).status, 400);
  assert.equal((await call('DELETE', {})).status, 400);
  assert.equal((await list()).length, 1);
});

test('링크 없는 항목도 담긴다', async () => {
  await call('POST', item({url: ''}));
  assert.equal((await list())[0].url, '');
});

test('DB가 없으면 503', async () => {
  env.DB = undefined;
  assert.equal((await call('GET')).status, 503);
});

// ---------- 이름표 ----------
const key = (o) => globalThis.dailyScrap.keyOf({cat: 1, date: '2026-12-22', title: 't', url: '', ...o});

test('같은 저장소는 날짜와 섹션이 달라도 하나', () => {
  assert.equal(key({cat: 4, date: '2026-12-21', title: 'Obra/Superpowers'}), key({cat: 5, title: 'obra/superpowers'}));
});
test('LLM 랭킹은 괄호 속 점수가 바뀌어도 같은 모델', () => {
  assert.equal(key({cat: 3, title: 'Kimi K3.1 Pro (Moonshot AI, 43점, 유지)'}), key({cat: 3, date: '2026-12-21', title: 'Kimi K3.1 Pro (Moonshot AI, 42점, 신규)'}));
});
test('뉴스는 제목이 같아도 날짜나 링크가 다르면 다른 항목', () => {
  const a = key({cat: 2, title: '@OpenAI', url: 'https://a.com/1'});
  assert.notEqual(a, key({cat: 2, title: '@OpenAI', url: 'https://a.com/2'}));
  assert.notEqual(a, key({cat: 2, title: '@OpenAI', url: 'https://a.com/1', date: '2026-12-21'}));
});
test('이름표는 서버 한도(600자)를 넘지 않는다', () => {
  assert.ok(key({title: 'x'.repeat(500), url: 'https://a.com/' + 'y'.repeat(900)}).length <= 600);
});
