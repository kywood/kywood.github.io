// 할 일 REST (/api/todos) 를 가짜 D1 위에서 돌린다.  실행: npm test
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {onRequest as api} from '../functions/api/[[path]].js';

function fakeD1() {
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async (col) => { const r = sql.prepare(q).get(...args); return r == null ? null : col ? r[col] : r; },
    all: async () => ({results: sql.prepare(q).all(...args)}),
    run: async () => { const r = sql.prepare(q).run(...args); return {success: true, meta: {changes: Number(r.changes)}}; },
    _exec: () => sql.prepare(q).run(...args)
  });
  return {prepare: (q) => stmt(q), batch: async (list) => list.map((s) => s._exec()), _sql: sql};
}

const ORIGIN = 'https://wood-hub.pages.dev';
const KIM = 'kim-secret-token-1234567890', MUZE = 'muze-secret-token-0987654321';
let env;
beforeEach(() => {
  env = {DB: fakeD1(), HUB_PASSWORD: 'pw-123', HUB_TODO_TOKENS: `김실장:${KIM}, muze:${MUZE}`, ASSETS: {fetch: async () => new Response('no', {status: 404})}};
});
function ctx(path, {method = 'GET', body, token = KIM, cookie} = {}) {
  const h = new Headers({'cf-connecting-ip': '1.2.3.4'});
  if (token) h.set('authorization', 'Bearer ' + token);
  if (cookie) h.set('cookie', cookie);
  const request = new Request(ORIGIN + path, {method, headers: h, body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body)});
  const segs = path.split('?')[0].replace(/^\/api\/?/, '').split('/').filter(Boolean);
  return {request, env, params: {path: segs}, waitUntil() {}};
}
const call = async (path, opt) => { const r = await api(ctx(path, opt)); return {status: r.status, body: await r.json()}; };
const add = async (b, opt = {}) => { const r = await call('/api/todos', {method: 'POST', body: b, ...opt}); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };

// ---------- 열쇠 ----------
test('열쇠 없으면 401, 틀린 열쇠도 401', async () => {
  assert.equal((await call('/api/todos', {token: null})).status, 401);
  assert.equal((await call('/api/todos', {token: 'nope'})).status, 401);
  assert.equal((await call('/api/todos', {method: 'POST', token: 'nope', body: {title: 'x'}})).status, 401);
});

test('서버에 열쇠 목록이 없으면 503 hub_setup', async () => {
  delete env.HUB_TODO_TOKENS;
  const r = await call('/api/todos');
  assert.equal(r.status, 503);
  assert.equal(r.body.error.type, 'hub_setup');
});

test('기기 암호 쿠키는 읽기만 되고 쓰기는 403', async () => {
  const lr = await api(ctx('/api/login', {method: 'POST', body: {password: 'pw-123'}, token: null}));
  const cookie = lr.headers.get('set-cookie').split(';')[0];
  await add({title: '읽기 시험'});
  const g = await call('/api/todos', {token: null, cookie});
  assert.equal(g.status, 200);
  assert.equal(g.body.todos.length, 1);
  assert.equal((await call('/api/todos', {method: 'POST', token: null, cookie, body: {title: 'x'}})).status, 403);
});

// ---------- 추가와 보기 ----------
test('추가하면 기본값과 만든 사람, 만든 때가 들어간다', async () => {
  const t = await add({title: '퍼즐버블 이름 후보 정리', due: '2026-12-18', tags: ['게임'], priority: 'high', note: '5개'});
  assert.match(t.id, /^t_[0-9a-z]{10}$/);
  assert.equal(t.status, 'open');
  assert.equal(t.priority, 'high');
  assert.deepEqual(t.tags, ['게임']);
  assert.equal(t.created_by, '김실장');
  assert.ok(t.created_at);
  assert.equal(t.done_at, null);
  const one = await call('/api/todos/' + t.id);
  assert.equal(one.status, 200);
  assert.equal(one.body.title, '퍼즐버블 이름 후보 정리');
  assert.equal(one.body.log.length, 1);
  assert.equal(one.body.log[0].who, '김실장');
  assert.equal(one.body.log[0].action, 'add');
});

test('잘못된 값은 400', async () => {
  const bad = async (b) => assert.equal((await call('/api/todos', {method: 'POST', body: b})).status, 400, JSON.stringify(b));
  await bad({});
  await bad({title: '   '});
  await bad({title: 'x'.repeat(201)});
  await bad({title: 'a', due: '12/18'});
  await bad({title: 'a', due: '2026-13-01'});
  await bad({title: 'a', priority: 'urgent'});
  await bad({title: 'a', status: 'gone'});
  await bad({title: 'a', tags: 'x'});
  await bad({title: 'a', tags: ['x'.repeat(31)]});
  await bad('not json');
});

test('마감 시간까지 쓸 수 있다', async () => {
  const t = await add({title: 'a', due: '2026-12-18T18:00'});
  assert.equal(t.due, '2026-12-18T18:00');
});

test('없는 id는 404', async () => {
  assert.equal((await call('/api/todos/t_nothing123')).status, 404);
  assert.equal((await call('/api/todos/t_nothing123', {method: 'PATCH', body: {title: 'b'}})).status, 404);
});

// ---------- 목록 거르기 ----------
test('목록은 기본으로 끝나지 않은 것만, 거르기가 된다', async () => {
  const a = await add({title: '회사 일', tags: ['회사'], due: '2026-12-17'});
  await add({title: '게임 일', tags: ['게임'], due: '2026-12-25'});
  const c = await add({title: '집 일', tags: ['집']});
  await call(`/api/todos/${c.id}/complete`, {method: 'POST'});
  let r = await call('/api/todos');
  assert.deepEqual(r.body.todos.map((x) => x.title).sort(), ['게임 일', '회사 일']);
  r = await call('/api/todos?status=done');
  assert.deepEqual(r.body.todos.map((x) => x.title), ['집 일']);
  r = await call('/api/todos?tag=' + encodeURIComponent('회사'));
  assert.deepEqual(r.body.todos.map((x) => x.id), [a.id]);
  r = await call('/api/todos?due_before=2026-12-20');
  assert.deepEqual(r.body.todos.map((x) => x.id), [a.id]);
  r = await call('/api/todos?q=' + encodeURIComponent('게임'));
  assert.deepEqual(r.body.todos.map((x) => x.title), ['게임 일']);
  r = await call('/api/todos?status=all');
  assert.equal(r.body.todos.length, 3);
});

test('꼬리표 거르기는 다른 꼬리표의 일부와 헷갈리지 않는다', async () => {
  await add({title: 'a', tags: ['회사일']});
  const r = await call('/api/todos?tag=' + encodeURIComponent('회사'));
  assert.equal(r.body.todos.length, 0);
});

// ---------- 고치기, 끝남, 지우기 ----------
test('고치기는 보낸 칸만 바꾸고 기록에 남는다 (PATCH와 POST 둘 다)', async () => {
  const t = await add({title: 'a', note: 'n', due: '2026-12-18'});
  let r = await call('/api/todos/' + t.id, {method: 'PATCH', body: {due: '2026-12-19'}});
  assert.equal(r.status, 200);
  assert.equal(r.body.due, '2026-12-19');
  assert.equal(r.body.note, 'n');
  r = await call('/api/todos/' + t.id, {method: 'POST', body: {status: 'doing', due: null}, token: MUZE});
  assert.equal(r.body.status, 'doing');
  assert.equal(r.body.due, null);
  const log = (await call('/api/todos/' + t.id)).body.log;
  assert.equal(log.length, 3);
  assert.equal(log[2].who, 'muze');
  assert.deepEqual(log[1].changes.due, ['2026-12-18', '2026-12-19']);
});

test('끝남 표시는 done_at을 채우고, 되돌리면 비운다', async () => {
  const t = await add({title: 'a'});
  let r = await call(`/api/todos/${t.id}/complete`, {method: 'POST', body: {note: 'wood: 했어'}});
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'done');
  assert.ok(r.body.done_at);
  assert.equal(r.body.note, 'wood: 했어');
  r = await call(`/api/todos/${t.id}/complete`, {method: 'POST', body: {undo: true}});
  assert.equal(r.body.status, 'open');
  assert.equal(r.body.done_at, null);
  r = await call('/api/todos/' + t.id, {method: 'PATCH', body: {status: 'done'}});
  assert.ok(r.body.done_at);
});

test('지우면 휴지통으로 가고 되살릴 수 있다 (DELETE와 POST /delete)', async () => {
  const t = await add({title: 'a'});
  let r = await call('/api/todos/' + t.id, {method: 'DELETE'});
  assert.equal(r.status, 200);
  assert.equal((await call('/api/todos?status=all')).body.todos.length, 0);
  assert.equal((await call('/api/todos?deleted=1')).body.todos.length, 1);
  assert.equal((await call('/api/todos/' + t.id, {method: 'PATCH', body: {title: 'b'}})).status, 404);
  r = await call(`/api/todos/${t.id}/restore`, {method: 'POST'});
  assert.equal(r.status, 200);
  assert.equal((await call('/api/todos')).body.todos.length, 1);
  r = await call(`/api/todos/${t.id}/delete`, {method: 'POST'});
  assert.equal(r.status, 200);
  const log = (await call('/api/todos/' + t.id)).body.log.map((x) => x.action);
  assert.deepEqual(log, ['add', 'delete', 'restore', 'delete']);
});

test('휴지통에서 30일 지난 것은 정리된다', async () => {
  const t = await add({title: 'old'});
  await call('/api/todos/' + t.id, {method: 'DELETE'});
  env.DB._sql.prepare('UPDATE todos SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 86400e3).toISOString(), t.id);
  await add({title: 'new'});
  assert.equal((await call('/api/todos/' + t.id)).status, 404);
});

// ---------- 일일 보고용 현황 ----------
test('summary는 남은 것, 그날 끝낸 것, 마감 지난 것을 준다', async () => {
  const late = await add({title: '지난 것', due: '2026-12-10'});
  await add({title: '남은 것', due: '2030-01-01'});
  const d = await add({title: '끝낸 것'});
  await call(`/api/todos/${d.id}/complete`, {method: 'POST'});
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const r = await call('/api/todos/summary');
  assert.equal(r.status, 200);
  assert.equal(r.body.date, today);
  assert.deepEqual(r.body.open.map((x) => x.title).sort(), ['남은 것', '지난 것']);
  assert.deepEqual(r.body.done_today.map((x) => x.title), ['끝낸 것']);
  assert.deepEqual(r.body.overdue.map((x) => x.id), [late.id]);
  const other = await call('/api/todos/summary?date=2026-01-01');
  assert.equal(other.body.done_today.length, 0);
  assert.equal((await call('/api/todos/summary?date=bad')).status, 400);
});

// ---------- 너무 자주 ----------
test('열쇠마다 1분에 60번 넘으면 429', async () => {
  for (let i = 0; i < 60; i++) assert.equal((await call('/api/todos')).status, 200);
  const r = await call('/api/todos');
  assert.equal(r.status, 429);
  assert.equal((await call('/api/todos', {token: MUZE})).status, 200);
});
