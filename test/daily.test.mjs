// 일일 보고 DB 창구(lib/daily.js) — 실제 SQLite로 흉내 낸 D1 위에서.  실행: node --test test/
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
    run: async () => { sql.prepare(q).run(...args); return {success: true}; },
    _exec: () => sql.prepare(q).run(...args)
  });
  return {prepare: (q) => stmt(q), batch: async (list) => list.map((s) => s._exec()), _sql: sql};
}
const ORIGIN = 'https://wood-hub.pages.dev', TOKEN = 'daily-token-1';
const MD = (n) => `# 일일 보고 — ${n}\n\n## [1] AI 주요 소식\n\n1. **제목 ${n}**\n\n설명\n`;
let env, files, assetCalls;
beforeEach(() => {
  // 저장소에 있던 정적 보고 두 개
  files = {
    '/hub/daily/reports/index.json': JSON.stringify(['2026-12-13', '2026-12-12']),
    '/hub/daily/reports/2026-12-12.md': MD('12-12'),
    '/hub/daily/reports/2026-12-13.md': MD('12-13')
  };
  assetCalls = 0;
  env = {DB: fakeD1(), HUB_DAILY_TOKEN: TOKEN, HUB_BROADCAST_TOKEN: 'bc-token', HUB_PASSWORD: 'pw',
    ASSETS: {fetch: async (req) => { assetCalls++; const p = new URL(req.url).pathname; return p in files ? new Response(files[p]) : new Response('no', {status: 404}); }}};
});
function ctx(path, {method = 'GET', body, headers = {}} = {}) {
  const request = new Request(ORIGIN + path, {method, headers: new Headers(headers),
    body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body)});
  const segs = path.split('?')[0].replace(/^\/api\/?/, '').split('/').filter(Boolean);
  return {request, env, params: {path: segs}, waitUntil: () => {}};
}
const key = {authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json'};
const send = (b, h = key) => api(ctx('/api/daily', {method: 'POST', body: b, headers: h}));
const list = async () => (await api(ctx('/api/daily'))).json();
const one = (d) => api(ctx('/api/daily/' + d));

test('처음 읽을 때 저장소의 보고를 DB로 옮기고, 목록은 최신이 앞', async () => {
  const j = await list();
  assert.deepEqual(j.dates.map((x) => x.date), ['2026-12-13', '2026-12-12']);
  assert.equal(j.dates[0].version, 1);
  assert.equal(j.dates[0].chars, MD('12-13').length);
  const r = await one('2026-12-12');
  assert.equal(r.status, 200);
  assert.equal((await r.json()).markdown, MD('12-12'));
});

test('저장소에 새로 커밋된 날짜도 다음 읽기 때 따라 들어옴(이미 있는 날짜는 덮어쓰지 않음)', async () => {
  await list();
  assert.equal((await send({date: '2026-12-13', markdown: MD('서버판')})).status, 200);
  files['/hub/daily/reports/index.json'] = JSON.stringify(['2026-12-14', '2026-12-13', '2026-12-12']);
  files['/hub/daily/reports/2026-12-14.md'] = MD('12-14');
  const j = await list();
  assert.deepEqual(j.dates.map((x) => x.date), ['2026-12-14', '2026-12-13', '2026-12-12']);
  assert.equal((await (await one('2026-12-13')).json()).markdown, MD('서버판'));
});

test('보내기: 열쇠가 맞으면 저장하고 판 번호를 올림', async () => {
  let r = await send({date: '2026-12-20', markdown: MD('a')});
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), {ok: true, date: '2026-12-20', version: 1, chars: MD('a').length});
  r = await send({date: '2026-12-20', markdown: MD('b')});
  assert.equal((await r.json()).version, 2);
  const g = await (await one('2026-12-20')).json();
  assert.equal(g.markdown, MD('b'));
  assert.equal(g.version, 2);
  assert.equal((await list()).dates[0].date, '2026-12-20');
});

test('판은 날짜마다 최근 5개만 남음', async () => {
  for (let i = 1; i <= 7; i++) await send({date: '2026-12-20', markdown: MD(String(i))});
  const vs = env.DB._sql.prepare('SELECT v FROM daily_report_version WHERE date = ? ORDER BY v').all('2026-12-20').map((x) => x.v);
  assert.deepEqual(vs, [3, 4, 5, 6, 7]);
});

test('열쇠가 없거나 틀리면 401, 기기 암호·방송국 열쇠로는 못 씀', async () => {
  assert.equal((await send({date: '2026-12-20', markdown: MD('a')}, {'content-type': 'application/json'})).status, 401);
  assert.equal((await send({date: '2026-12-20', markdown: MD('a')}, {authorization: 'Bearer bc-token'})).status, 401);
  assert.equal((await one('2026-12-20')).status, 404);
});

test('서버에 열쇠가 설정되지 않았으면 503', async () => {
  delete env.HUB_DAILY_TOKEN;
  const r = await send({date: '2026-12-20', markdown: MD('a')});
  assert.equal(r.status, 503);
});

test('잘못된 본문은 400과 이유', async () => {
  for (const b of [
    {date: '2026-13-40', markdown: MD('a')},
    {date: '20261220', markdown: MD('a')},
    {date: '2026-12-20'},
    {date: '2026-12-20', markdown: '섹션 없는 글'},
    {date: '2026-12-20', markdown: MD('a') + 'x'.repeat(300 * 1024)}
  ]) {
    const r = await send(b);
    assert.equal(r.status, 400, JSON.stringify(b).slice(0, 80));
    assert.match((await r.json()).error.message, /\S/);
  }
  assert.equal((await send('{깨진 json')).status, 400);
});

test('지우기: 화면에서 빠지고, 저장소에 같은 날짜가 있어도 되살아나지 않음', async () => {
  await list();
  const r = await send({date: '2026-12-12', remove: true});
  assert.equal(r.status, 200);
  assert.deepEqual((await list()).dates.map((x) => x.date), ['2026-12-13']);
  assert.equal((await one('2026-12-12')).status, 404);
  // 다시 보내면 돌아옴
  await send({date: '2026-12-12', markdown: MD('다시')});
  assert.equal((await (await one('2026-12-12')).json()).markdown, MD('다시'));
});

test('읽기는 암호 없이 공개, 없는 날짜·이상한 주소는 404', async () => {
  assert.equal((await one('2026-01-01')).status, 404);
  assert.equal((await one('abc')).status, 404);
});

test('저장소 목록을 못 읽어도 DB 내용은 그대로 보여 줌', async () => {
  await send({date: '2026-12-20', markdown: MD('a')});
  env.ASSETS.fetch = async () => { throw new Error('down'); };
  assert.deepEqual((await list()).dates.map((x) => x.date), ['2026-12-20']);
});
