// 서버(lib/server.js, functions/api)를 실제 SQLite로 흉내 낸 D1 위에서 돌린다.  실행: node --test test/
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import * as S from '../lib/server.js';
import {onRequest as api} from '../functions/api/[[path]].js';
import {onRequestGet as paperRoute} from '../functions/hub/papers/[name].js';

// D1과 같은 모양(prepare/bind/first/all/run, batch)의 작은 가짜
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
const STATIC = {
  '/hub/papers/index.json': JSON.stringify([{slug: 'ragas', name: 'RAGAS', at: '2026-12-14'}, {slug: 'ares', name: 'ARES'}]),
  '/hub/papers/ragas': '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src https://kywood.github.io/hub/bot.js; connect-src \'self\'">RAGAS',
  '/hub/papers/ares': 'ARES page'
};
let env, upstream, calls, waits;
beforeEach(() => {
  env = {
    DB: fakeD1(), HUB_PASSWORD: 'pw-123', ANTHROPIC_API_KEY: 'sk-ant-server', GITHUB_TOKEN: 'ghp_server',
    ASSETS: {fetch: async (r) => { const p = new URL(r.url).pathname; return STATIC[p] ? new Response(STATIC[p]) : new Response('no', {status: 404}); }}
  };
  calls = []; waits = [];
  upstream = null;
  globalThis.fetch = async (url, init) => { calls.push({url: String(url), init}); return upstream(String(url), init); };
});

function ctx(path, {method = 'GET', body, cookie, headers = {}} = {}) {
  const h = new Headers({'cf-connecting-ip': '1.2.3.4', ...headers});
  if (cookie) h.set('cookie', cookie);
  const request = new Request(ORIGIN + path, {method, headers: h, body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body)});
  const segs = path.split('?')[0].replace(/^\/api\/?/, '').split('/').filter(Boolean);
  return {request, env, params: {path: segs}, waitUntil: (p) => waits.push(p), next: async () => new Response('static:' + path, {headers: {'content-type': 'text/plain'}})};
}
async function loginCookie() {
  const r = await api(ctx('/api/login', {method: 'POST', body: {password: 'pw-123'}}));
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}
const errType = async (r) => (await r.json()).error.type;


// ---------- 암호 ----------
test('틀린 암호는 401 hub_locked', async () => {
  const r = await api(ctx('/api/login', {method: 'POST', body: {password: 'nope'}}));
  assert.equal(r.status, 401);
  assert.equal(await errType(r), 'hub_locked');
});

test('하루에 10번 틀리면 맞는 암호도 막는다', async () => {
  for (let i = 0; i < 10; i++) await api(ctx('/api/login', {method: 'POST', body: {password: 'x'}}));
  const r = await api(ctx('/api/login', {method: 'POST', body: {password: 'pw-123'}}));
  assert.equal(r.status, 429);
});

test('맞는 암호는 HttpOnly·Secure 쿠키를 주고, 그 쿠키로 /api/me가 열린다', async () => {
  const r = await api(ctx('/api/login', {method: 'POST', body: {password: 'pw-123'}}));
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/); assert.match(sc, /Secure/); assert.match(sc, /SameSite=Strict/);
  const me = await api(ctx('/api/me', {cookie: sc.split(';')[0]}));
  assert.equal(me.status, 200);
});

test('쿠키를 고치거나 암호가 바뀌면 다시 잠긴다', async () => {
  const c = await loginCookie();
  assert.equal((await api(ctx('/api/me', {cookie: c.slice(0, -2) + 'xx'}))).status, 401);
  env.HUB_PASSWORD = 'changed';
  assert.equal((await api(ctx('/api/me', {cookie: c}))).status, 401);
});

test('쿠키 없이 Claude·GitHub·논문 저장은 잠겨 있다', async () => {
  for (const [p, m] of [['/api/claude', 'POST'], ['/api/gh/user', 'GET'], ['/api/papers', 'POST'], ['/api/usage', 'GET']]) {
    const r = await api(ctx(p, {method: m, body: m === 'POST' ? {} : undefined}));
    assert.equal(r.status, 401, p);
  }
  assert.equal(calls.length, 0);
});

// ---------- Claude와 하루 한도 ----------
const MSG = {model: 'claude-opus-5-5', max_tokens: 10, messages: [{role: 'user', content: 'hi'}]};

test('Claude 요청에 서버 키를 붙이고, 브라우저가 보낸 키는 버린다', async () => {
  const c = await loginCookie();
  upstream = () => new Response(JSON.stringify({model: 'claude-opus-5-5', usage: {input_tokens: 1000, output_tokens: 1000}}), {headers: {'content-type': 'application/json'}});
  const r = await api(ctx('/api/claude', {method: 'POST', body: MSG, cookie: c, headers: {'x-api-key': 'sk-ant-browser'}}));
  assert.equal(r.status, 200);
  assert.equal(calls[0].init.headers['x-api-key'], 'sk-ant-server');
});

test('응답 usage로 오늘 요금을 쌓는다 (입력 1000·출력 1000 = 0.024달러)', async () => {
  const c = await loginCookie();
  upstream = () => new Response(JSON.stringify({model: 'claude-opus-5-5', usage: {input_tokens: 1000, output_tokens: 1000}}));
  await api(ctx('/api/claude', {method: 'POST', body: MSG, cookie: c}));
  const u = await (await api(ctx('/api/usage', {cookie: c}))).json();
  assert.equal(u.limit, 5);
  assert.ok(Math.abs(u.usd - 0.024) < 1e-9, String(u.usd));
});

test('스트림 응답도 끝까지 읽어 usage를 센다 (검색 2번 포함)', async () => {
  const c = await loginCookie();
  const sse = 'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5-5","usage":{"input_tokens":2000,"output_tokens":1}}}\n\n' +
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"usage"}}\n\n' +
    'event: message_delta\ndata: {"type":"message_delta","delta":{},"usage":{"output_tokens":500,"server_tool_use":{"web_search_requests":2}}}\n\n';
  upstream = () => new Response(sse, {headers: {'content-type': 'text/event-stream'}});
  const r = await api(ctx('/api/claude', {method: 'POST', body: {...MSG, stream: true}, cookie: c}));
  assert.equal(await r.text(), sse); // 브라우저는 원본 스트림을 그대로 받는다
  await Promise.all(waits);
  const u = await (await api(ctx('/api/usage', {cookie: c}))).json();
  assert.ok(Math.abs(u.usd - (2000 * 4 + 500 * 20) / 1e6 - 0.02) < 1e-9, String(u.usd));
});

test('오늘 한도를 넘었으면 Claude를 부르지 않고 429 hub_budget', async () => {
  const c = await loginCookie();
  env.DAILY_LIMIT_USD = '5';
  await S.db(env);
  await env.DB.prepare('INSERT INTO usage (day, usd, calls) VALUES (?, 5.01, 9)').bind(S.kstDay()).run();
  upstream = () => assert.fail('부르면 안 됨');
  const r = await api(ctx('/api/claude', {method: 'POST', body: MSG, cookie: c}));
  assert.equal(r.status, 429);
  assert.equal(await errType(r), 'hub_budget');
});

test('요금표에 없는 모델은 받지 않는다', async () => {
  const c = await loginCookie();
  const r = await api(ctx('/api/claude', {method: 'POST', body: {...MSG, model: 'claude-fable-5-2'}, cookie: c}));
  assert.equal(r.status, 400);
  assert.equal(calls.length, 0);
});

test('대체 모델이 답하면 그 모델 값, 모르는 모델이면 비싼 값으로 센다', () => {
  const u = {input_tokens: 1e6, output_tokens: 0};
  assert.equal(S.costOf('claude-opus-4-8', u), 5);
  assert.equal(S.costOf('claude-mystery', u), 10);
});

test('서버 키가 틀리면 401을 그대로 넘기지 않고 hub_setup으로 알린다 (암호 창과 헷갈리지 않게)', async () => {
  const c = await loginCookie();
  upstream = () => new Response('{"type":"error","error":{"type":"authentication_error"}}', {status: 401});
  const r = await api(ctx('/api/claude', {method: 'POST', body: MSG, cookie: c}));
  assert.equal(r.status, 502);
  assert.equal(await errType(r), 'hub_setup');
});

test('DB가 아직 없으면 Claude는 막는다 (한도를 셀 수 없어서)', async () => {
  const c = await loginCookie();
  delete env.DB;
  const r = await api(ctx('/api/claude', {method: 'POST', body: MSG, cookie: c}));
  assert.equal(r.status, 503);
});

// ---------- GitHub ----------
test('GitHub 요청에 서버 토큰을 붙이고 다음 쪽 링크를 /api/gh로 바꾼다', async () => {
  const c = await loginCookie();
  upstream = () => new Response('[]', {headers: {'content-type': 'application/json', link: '<https://api.github.com/user/repos?page=2>; rel="next"'}});
  const r = await api(ctx('/api/gh/user/repos?per_page=100', {cookie: c}));
  assert.equal(calls[0].url, 'https://api.github.com/user/repos?per_page=100');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ghp_server');
  assert.equal(r.headers.get('link'), '<' + ORIGIN + '/api/gh/user/repos?page=2>; rel="next"');
});

// ---------- 논문 ----------
test('논문 목록은 암호 없이 열리고, 처음 열 때 정적 논문을 DB로 옮긴다', async () => {
  const r = await api(ctx('/api/papers'));
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).map((p) => p.slug), ['ragas', 'ares']);
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM papers').first('n');
  assert.equal(n, 2);
});

test('새로 만든 논문은 목록 맨 앞에 들어가고, 같은 slug는 덮어쓴다', async () => {
  const c = await loginCookie();
  await api(ctx('/api/papers', {method: 'POST', cookie: c, body: {entry: {slug: 'new-one', name: 'New'}, html: '<p>new</p>'}}));
  const r = await api(ctx('/api/papers', {method: 'POST', cookie: c, body: {entry: {slug: 'ares', name: 'ARES v2'}, html: '<p>ares2</p>'}}));
  const list = await r.json();
  assert.deepEqual(list.map((p) => p.slug), ['ares', 'new-one', 'ragas']);
  assert.equal(list[0].name, 'ARES v2');
});

test('잘못된 slug는 저장하지 않는다', async () => {
  const c = await loginCookie();
  const r = await api(ctx('/api/papers', {method: 'POST', cookie: c, body: {entry: {slug: '../x'}, html: 'x'}}));
  assert.equal(r.status, 400);
});

test('논문 페이지 주소는 DB에서 주고, 묻기 봇 주소를 지금 사이트로 고친다', async () => {
  const r = await paperRoute({...ctx('/hub/papers/ragas.html'), params: {name: 'ragas.html'}});
  const t = await r.text();
  assert.match(t, /script-src https:\/\/wood-hub\.pages\.dev\/hub\/bot\.js;/);
  assert.doesNotMatch(t, /kywood\.github\.io/);
  // 저장된 HTML과 상관없이 서버가 CSP 헤더를 건다 (스크립트는 묻기 봇 하나만)
  assert.match(r.headers.get('content-security-policy'), /script-src https:\/\/wood-hub\.pages\.dev\/hub\/bot\.js;/);
});

test('index.json은 DB 목록, papers.js·example은 정적 파일로 넘긴다', async () => {
  const j = await paperRoute({...ctx('/hub/papers/index.json'), params: {name: 'index.json'}});
  assert.equal((await j.json()).length, 2);
  for (const name of ['papers.js', 'example.html', 'index.html']) {
    const r = await paperRoute({...ctx('/hub/papers/' + name), params: {name}});
    assert.equal(await r.text(), 'static:/hub/papers/' + name);
  }
});

test('DB가 없으면 논문 페이지는 정적 파일로 넘긴다', async () => {
  delete env.DB;
  const r = await paperRoute({...ctx('/hub/papers/ragas.html'), params: {name: 'ragas.html'}});
  assert.equal(await r.text(), 'static:/hub/papers/ragas.html');
});

// ---------- 코드 리뷰 반영 ----------
test('스트림을 중간에 끊어도 시작할 때 잡아 둔 요금이 남는다 (한도를 못 피한다)', async () => {
  const c = await loginCookie();
  upstream = () => new Response(new ReadableStream({start(ctl) { ctl.error(new Error('client gone')); }}), {headers: {'content-type': 'text/event-stream'}});
  await api(ctx('/api/claude', {method: 'POST', body: {...MSG, stream: true, max_tokens: 16000}, cookie: c}));
  await Promise.allSettled(waits);
  const u = await (await api(ctx('/api/usage', {cookie: c}))).json();
  assert.ok(u.usd >= 16000 * 20 / 1e6, String(u.usd));
});

test('동시에 여러 요청이 와도 잡아 둔 요금 때문에 한도를 크게 넘지 않는다', async () => {
  const c = await loginCookie();
  await S.db(env);
  await env.DB.prepare('INSERT INTO usage (day, usd, calls) VALUES (?, 4.0, 1)').bind(S.kstDay()).run();
  let release; const gate = new Promise((r) => { release = r; });
  upstream = async () => { await gate; return new Response(JSON.stringify({model: 'claude-opus-5-5', usage: {input_tokens: 10, output_tokens: 10}})); };
  const big = {...MSG, max_tokens: 64000}; // 잡아 둘 요금 1.28달러
  const first = api(ctx('/api/claude', {method: 'POST', body: big, cookie: c}));
  await new Promise((r) => setTimeout(r, 20));
  const second = await api(ctx('/api/claude', {method: 'POST', body: big, cookie: c}));
  assert.equal(second.status, 429);
  release(); assert.equal((await first).status, 200);
});

test('저장소에 나중에 추가된 정적 논문도 목록에 들어온다', async () => {
  await api(ctx('/api/papers'));
  STATIC['/hub/papers/index.json'] = JSON.stringify([{slug: 'late', name: 'Late'}, ...JSON.parse(STATIC['/hub/papers/index.json'])]);
  STATIC['/hub/papers/late'] = 'late page';
  try {
    const list = await (await api(ctx('/api/papers'))).json();
    assert.ok(list.some((p) => p.slug === 'late'));
  } finally { STATIC['/hub/papers/index.json'] = JSON.stringify(JSON.parse(STATIC['/hub/papers/index.json']).slice(1)); delete STATIC['/hub/papers/late']; }
});

test('index·example·papers 같은 예약된 이름은 저장하지 않는다', async () => {
  const c = await loginCookie();
  for (const slug of ['index', 'example', 'papers']) {
    const r = await api(ctx('/api/papers', {method: 'POST', cookie: c, body: {entry: {slug}, html: 'x'}}));
    assert.equal(r.status, 400, slug);
  }
});

test('목록 페이지(index.html)에는 논문용 CSP를 걸지 않는다', async () => {
  const r = await paperRoute({...ctx('/hub/papers/index.html'), params: {name: 'index.html'}, next: async () => new Response('<html>', {headers: {'content-type': 'text/html'}})});
  assert.equal(r.headers.get('content-security-policy'), null);
});

test('DB가 오류를 내면 논문 페이지는 정적 파일로 넘긴다', async () => {
  env.DB.prepare = () => { throw new Error('d1 down'); };
  const r = await paperRoute({...ctx('/hub/papers/ragas.html'), params: {name: 'ragas.html'}});
  assert.equal(r.status, 200);
});

test('Claude 요청 본문이 객체가 아니면 400', async () => {
  const c = await loginCookie();
  const r = await api(ctx('/api/claude', {method: 'POST', body: 'null', cookie: c}));
  assert.equal(r.status, 400);
});

// ---------- 방송국 ----------
const BTOKEN = 'bc-token-xyz';
const bpost = (body, token = BTOKEN, extra = {}) => api(ctx('/api/broadcast', {method: 'POST', body, headers: token ? {authorization: 'Bearer ' + token} : {}, ...extra}));
const bget = async () => { const r = await api(ctx('/api/broadcast')); assert.equal(r.status, 200); return r.json(); };
const BINFO = {title: '뉴스 · 12월 17일', youtube: '', preview: '', headlines: ['첫 소식']};
const BRUN = {status: 'running', started: '2026-12-17T22:50:16', stages: [{key: 'anchor', label: '앵커', state: 'running', seconds: 0}]};
const withStatic = (b, r) => {
  STATIC['/hub/broadcast/data/broadcasts.json'] = JSON.stringify({broadcasts: b});
  STATIC['/hub/broadcast/data/runs.json'] = JSON.stringify({runs: r});
};
beforeEach(() => { delete STATIC['/hub/broadcast/data/broadcasts.json']; delete STATIC['/hub/broadcast/data/runs.json']; env.HUB_BROADCAST_TOKEN = BTOKEN; });

test('방송 보내기는 열쇠가 없거나 틀리면 401', async () => {
  assert.equal((await bpost({date: '2026-12-17', info: BINFO}, null)).status, 401);
  assert.equal((await bpost({date: '2026-12-17', info: BINFO}, 'wrong')).status, 401);
});

test('서버에 방송 열쇠가 없으면 보내기는 503 hub_setup', async () => {
  delete env.HUB_BROADCAST_TOKEN;
  const r = await bpost({date: '2026-12-17', info: BINFO});
  assert.equal(r.status, 503); assert.equal(await errType(r), 'hub_setup');
});

test('기기 암호 쿠키로는 방송을 보낼 수 없다', async () => {
  const c = await loginCookie();
  assert.equal((await bpost({date: '2026-12-17', info: BINFO}, null, {cookie: c})).status, 401);
});

test('방송 읽기는 암호 없이 열리고, 보낸 것을 JSON 두 개와 같은 모양으로 준다', async () => {
  assert.equal((await bpost({date: '2026-12-17', info: BINFO, run: BRUN})).status, 200);
  const d = await bget();
  assert.deepEqual(d.broadcasts, [{date: '2026-12-17', day: '2026-12-17', show: 'news', version: 1, ...BINFO}]);
  assert.deepEqual(d.runs, {'2026-12-17': BRUN});
});

test('같은 날짜로 다시 보내면 보낸 칸만 덮어쓴다', async () => {
  await bpost({date: '2026-12-17', info: BINFO, run: BRUN});
  await bpost({date: '2026-12-17', run: {status: 'done', total_seconds: 2000}});
  await bpost({date: '2026-12-17', info: {youtube: 'https://youtu.be/xrpx6Z4Ub64'}});
  const d = await bget();
  assert.equal(d.broadcasts[0].title, BINFO.title);
  assert.equal(d.broadcasts[0].youtube, 'https://youtu.be/xrpx6Z4Ub64');
  assert.equal(d.runs['2026-12-17'].status, 'done');
  assert.equal(d.runs['2026-12-17'].total_seconds, 2000);
  assert.equal(d.runs['2026-12-17'].started, BRUN.started);
});

test('제작 기록만 있고 방송 정보가 없는 날은 목록에 안 나오고 runs에만 있다', async () => {
  await bpost({date: '2026-12-18', run: BRUN});
  const d = await bget();
  assert.deepEqual(d.broadcasts, []);
  assert.ok(d.runs['2026-12-18']);
});

test('방송 목록은 날짜 최신이 앞', async () => {
  await bpost({date: '2026-12-15', info: BINFO});
  await bpost({date: '2026-12-17', info: BINFO});
  await bpost({date: '2026-12-16', info: BINFO});
  assert.deepEqual((await bget()).broadcasts.map((b) => b.date), ['2026-12-17', '2026-12-16', '2026-12-15']);
});

test('처음 한 번 저장소의 정적 방송 기록을 DB로 옮긴다', async () => {
  withStatic([{date: '2026-12-16', title: '옛 방송', youtube: 'https://youtu.be/xrpx6Z4Ub64'}], {'2026-12-16': {status: 'done', total_seconds: 2086}});
  const d = await bget();
  assert.equal(d.broadcasts[0].title, '옛 방송');
  assert.equal(d.runs['2026-12-16'].total_seconds, 2086);
  // 정적 파일이 사라져도 DB에 남는다
  withStatic([], {});
  assert.equal((await bget()).broadcasts.length, 1);
});

test('방송국이 먼저 보내도 옛 기록이 같이 옮겨진다', async () => {
  withStatic([{date: '2026-12-16', title: '옛 방송'}], {});
  await bpost({date: '2026-12-17', info: BINFO});
  assert.deepEqual((await bget()).broadcasts.map((b) => b.date), ['2026-12-17', '2026-12-16']);
});

test('잘못된 날짜·영상 주소·본문은 받지 않는다', async () => {
  for (const bad of [
    {info: BINFO}, {date: '17일', info: BINFO}, {date: '2026-12-17'}, {date: '2026-12-17', info: 'x'}, {date: '2026-12-17', run: [1]},
    {date: '2026-12-17', info: {youtube: 'javascript:alert(1)'}}, {date: '2026-12-17', info: {youtube: 'https://evil.com/youtu.be/x'}},
    {date: '2026-12-17', info: {preview: 'http://pc.tail1.ts.net/v'}}, {date: '2026-12-17', info: {preview: 'https://evil.com/?a.ts.net'}},
    {date: '2026-12-17', info: {headlines: 'x'}}
  ]) assert.equal((await bpost(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await bpost('not json')).status, 400);
  for (const ok of [
    {date: '2026-12-17-2', info: {youtube: 'https://www.youtube.com/watch?v=xrpx6Z4Ub64', preview: 'https://pc.tail1a2b.ts.net/video?id=a'}},
    {date: '2026-12-17', info: {youtube: '', preview: ''}}
  ]) assert.equal((await bpost(ok)).status, 200, JSON.stringify(ok));
});

test('1MB가 넘는 방송 본문은 받지 않는다', async () => {
  assert.equal((await bpost({date: '2026-12-17', run: {log: 'x'.repeat(1.1e6)}})).status, 400);
});

test('DB가 없으면 방송 창구는 503', async () => {
  delete env.DB;
  assert.equal((await api(ctx('/api/broadcast'))).status, 503);
  assert.equal((await bpost({date: '2026-12-17', info: BINFO})).status, 503);
});


// ---------- 공부 진도 ----------
test('공부 진도는 암호 없이 잠겨 있다', async () => {
  const r = await api(ctx('/api/study/rag-course'));
  assert.equal(r.status, 401);
  assert.equal(await errType(r), 'hub_locked');
  const w = await api(ctx('/api/study/rag-course', {method: 'POST', body: {step: 'w1-1', done: true}}));
  assert.equal(w.status, 401);
});

test('공부 진도를 체크하고 풀면 목록이 따라 바뀐다', async () => {
  const cookie = await loginCookie();
  let r = await api(ctx('/api/study/rag-course', {cookie}));
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).done, {});
  r = await api(ctx('/api/study/rag-course', {method: 'POST', cookie, body: {step: 'w1-1', done: true}}));
  assert.equal(r.status, 200);
  await api(ctx('/api/study/rag-course', {method: 'POST', cookie, body: {step: 'w1-task', done: true}}));
  const done = (await (await api(ctx('/api/study/rag-course', {cookie}))).json()).done;
  assert.deepEqual(Object.keys(done).sort(), ['w1-1', 'w1-task']);
  assert.match(done['w1-1'], /^\d{4}-\d{2}-\d{2}T/);
  await api(ctx('/api/study/rag-course', {method: 'POST', cookie, body: {step: 'w1-1', done: false}}));
  const after = (await (await api(ctx('/api/study/rag-course', {cookie}))).json()).done;
  assert.deepEqual(Object.keys(after), ['w1-task']);
});

test('강의끼리 진도가 섞이지 않는다', async () => {
  const cookie = await loginCookie();
  await api(ctx('/api/study/rag-course', {method: 'POST', cookie, body: {step: 'w1-1', done: true}}));
  const other = (await (await api(ctx('/api/study/other-course', {cookie}))).json()).done;
  assert.deepEqual(other, {});
});

test('잘못된 강의·단계 이름은 400', async () => {
  const cookie = await loginCookie();
  assert.equal((await api(ctx('/api/study/Bad_Course', {cookie}))).status, 400);
  assert.equal((await api(ctx('/api/study/rag-course', {method: 'POST', cookie, body: {step: '../x', done: true}}))).status, 400);
  assert.equal((await api(ctx('/api/study/rag-course', {method: 'POST', cookie, body: {step: 'w1-1', done: 'yes'}}))).status, 400);
});

// ---------- 방송국: 하루 여러 편 ----------
test('같은 날짜라도 show가 다르면 따로 남고, show를 빼면 기존 뉴스(news)다', async () => {
  await bpost({date: '2026-12-17', info: {title: '뉴스 · 12월 17일'}, run: BRUN});
  await bpost({date: '2026-12-17', show: 'gitrank', info: {title: 'GitHub 랭킹 · 12월 17일', headlines: ['1위 openai/plugins']}});
  await bpost({date: '2026-12-17', show: 'gitrank', info: {youtube: 'https://youtu.be/HsPvjV5sC6M'}});
  await bpost({date: '2026-12-17', show: 'news', run: {status: 'done'}});
  const d = await bget();
  const by = Object.fromEntries(d.broadcasts.map((b) => [b.show, b]));
  assert.equal(by.news.title, '뉴스 · 12월 17일');
  assert.equal(by.news.date, '2026-12-17');
  assert.equal(by.gitrank.title, 'GitHub 랭킹 · 12월 17일');
  assert.equal(by.gitrank.youtube, 'https://youtu.be/HsPvjV5sC6M');
  assert.equal(by.gitrank.day, '2026-12-17');
  assert.equal(d.runs[by.news.date].status, 'done');
  assert.equal(d.broadcasts.length, 2);
});

test('예전 기록(show 없음)은 news로 읽힌다', async () => {
  withStatic([{date: '2026-12-16', title: '옛 방송'}], {});
  const b = (await bget()).broadcasts[0];
  assert.equal(b.show, 'news'); assert.equal(b.day, '2026-12-16');
});

test('show·편 이름·예정 시각·순서가 잘못되면 받지 않는다', async () => {
  for (const bad of [
    {date: '2026-12-18', show: 'Git'}, {date: '2026-12-18', show: 'a b'}, {date: '2026-12-18', show: 'x'.repeat(11)}, {date: '2026-12-18', show: 3},
    {date: '2026-12-18-x', show: 'gitrank'},
    {date: '2026-12-18', info: {show_name: 3}}, {date: '2026-12-18', info: {show_name: 'x'.repeat(41)}},
    {date: '2026-12-18', info: {planned: '내일 아침'}}, {date: '2026-12-18', info: {order: 'first'}}
  ]) assert.equal((await bpost({info: {}, ...bad})).status, 400, JSON.stringify(bad));
  assert.equal((await bpost({date: '2026-12-18', show: 'gitrank', info: {show_name: 'GitHub 랭킹', planned: '2026-12-18T06:40', order: 2}})).status, 200);
});

// ---------- 방송국: 같은 편 여러 판 ----------
const entry = async (show = 'news') => (await bget()).broadcasts.find((b) => b.show === show);
test('version을 올려 보내면 새 판이 생기고 이전 판은 남는다, 목록은 최신 판', async () => {
  await bpost({date: '2026-12-18', show: 'gitrank', version: 1, info: {title: '랭킹', headlines: ['1위 a'], youtube: 'https://youtu.be/AAAAAAAAAAA'}, run: {status: 'done', started: '2026-12-18T06:00'}});
  await bpost({date: '2026-12-18', show: 'gitrank', version: 2, info: {note: '목소리 고침'}, run: {status: 'running', started: '2026-12-18T07:00'}});
  const b = await entry('gitrank');
  assert.deepEqual(b.versions.map((v) => v.v), [1, 2]);
  assert.equal(b.version, 2);
  assert.equal(b.title, '랭킹'); // 새 판은 제목·소식을 이어받는다
  assert.equal(b.youtube || '', ''); // 영상은 이어받지 않는다
  assert.equal(b.note, '목소리 고침');
  assert.equal(b.versions[0].info.youtube, 'https://youtu.be/AAAAAAAAAAA');
  assert.equal(b.versions[0].run.status, 'done');
  const d = await bget();
  assert.equal(d.runs[b.date].status, 'running');
});

test('version을 빼면 최신 판에 덮어쓴다', async () => {
  await bpost({date: '2026-12-18', version: 1, info: {title: '뉴스'}});
  await bpost({date: '2026-12-18', version: 2, run: {status: 'running'}});
  await bpost({date: '2026-12-18', info: {youtube: 'https://youtu.be/BBBBBBBBBBB'}, run: {status: 'done'}});
  const b = await entry();
  assert.equal(b.versions.length, 2);
  assert.equal(b.versions[1].info.youtube, 'https://youtu.be/BBBBBBBBBBB');
  assert.equal(b.versions[1].run.status, 'done');
  assert.equal(b.versions[0].info.youtube, undefined);
  assert.equal(b.youtube, 'https://youtu.be/BBBBBBBBBBB');
});

test('판 없이 쌓인 예전 기록에 2판을 보내면 예전 기록이 1판이 된다', async () => {
  await bpost({date: '2026-12-18', info: {title: '뉴스', youtube: 'https://youtu.be/AAAAAAAAAAA'}, run: {status: 'done'}});
  await bpost({date: '2026-12-18', version: 2, run: {status: 'running'}});
  const b = await entry();
  assert.deepEqual(b.versions.map((v) => [v.v, v.info.youtube || '', v.run.status]), [[1, 'https://youtu.be/AAAAAAAAAAA', 'done'], [2, '', 'running']]);
});

test('예전 판을 고쳐 보내도 목록의 최신 판은 그대로다', async () => {
  await bpost({date: '2026-12-18', version: 1, info: {title: '뉴스'}});
  await bpost({date: '2026-12-18', version: 2, info: {note: '두번째'}});
  await bpost({date: '2026-12-18', version: 1, info: {note: '첫번째'}});
  const b = await entry();
  assert.equal(b.version, 2); assert.equal(b.note, '두번째');
  assert.equal(b.versions[0].info.note, '첫번째');
});

test('편마다 최근 10판만 남긴다', async () => {
  for (let v = 1; v <= 12; v++) await bpost({date: '2026-12-18', version: v, info: {title: 't'}});
  assert.deepEqual((await entry()).versions.map((x) => x.v), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test('판이 하나도 없는 편은 versions가 없다', async () => {
  await bpost({date: '2026-12-18', info: {title: '뉴스'}});
  assert.equal((await entry()).versions, undefined);
});

test('잘못된 version·메모는 받지 않는다', async () => {
  for (const bad of [{version: 0}, {version: -1}, {version: 1.5}, {version: '2'}, {version: 1000}, {info: {note: 'x'.repeat(41)}}, {info: {note: 3}}])
    assert.equal((await bpost({date: '2026-12-18', info: {}, ...bad})).status, 400, JSON.stringify(bad));
});

test('version "new"면 서버가 다음 판 번호를 만들어 응답으로 준다', async () => {
  const r1 = await bpost({date: '2026-12-18', show: 'gitrank', version: 'new', info: {title: '랭킹'}});
  assert.deepEqual(await r1.json(), {ok: true, version: 1});
  const r2 = await bpost({date: '2026-12-18', show: 'gitrank', version: 'new', info: {note: '다시'}});
  assert.deepEqual(await r2.json(), {ok: true, version: 2});
  const r3 = await bpost({date: '2026-12-18', show: 'gitrank', version: 2, run: {status: 'running'}});
  assert.equal((await r3.json()).version, 2);
  assert.deepEqual((await entry('gitrank')).versions.map((v) => v.v), [1, 2]);
});

test('판 없이 쌓인 기록에 "new"를 보내면 예전 기록이 1판, 새 판은 2판', async () => {
  await bpost({date: '2026-12-18', info: {title: '뉴스'}, run: {status: 'done'}});
  assert.equal((await (await bpost({date: '2026-12-18', version: 'new', run: {status: 'running'}})).json()).version, 2);
});

test('version 없이 보내면 응답에도 최신 판 번호가 오고, 판 없는 편은 조회에서 1판이다', async () => {
  assert.deepEqual(await (await bpost({date: '2026-12-18', info: {title: '뉴스'}})).json(), {ok: true, version: 1});
  assert.equal((await entry()).version, 1);
});

test('유튜브 공개 범위 visibility는 public·unlisted만 받는다', async () => {
  for (const v of ['private', 'PUBLIC', 1]) assert.equal((await bpost({date: '2026-12-18', info: {visibility: v}})).status, 400, String(v));
  for (const v of ['public', 'unlisted', '']) assert.equal((await bpost({date: '2026-12-18', info: {visibility: v}})).status, 200, v);
});

test('쇼츠는 short로 한 개씩 보내고, 같은 id면 보낸 칸만 덮어쓴다', async () => {
  await bpost({date: '2026-12-18', show: 'gitrank', info: {title: '랭킹'}});
  assert.equal((await bpost({date: '2026-12-18', show: 'gitrank', short: {id: 's1', title: '1위 꼭지', from: '1위 꼭지', status: 'making'}})).status, 200);
  await bpost({date: '2026-12-18', show: 'gitrank', short: {id: 's2', status: 'planned', planned: '2026-12-18T08:30'}});
  await bpost({date: '2026-12-18', show: 'gitrank', short: {id: 's1', status: 'done', youtube: 'https://youtube.com/shorts/AAAAAAAAAAA', visibility: 'public', seconds: 42, posted: '2026-12-18T07:20'}});
  const b = await entry('gitrank');
  assert.equal(b.title, '랭킹');
  assert.deepEqual(b.shorts.map((s) => [s.id, s.status]), [['s1', 'done'], ['s2', 'planned']]);
  assert.equal(b.shorts[0].title, '1위 꼭지');
  assert.equal(b.shorts[0].seconds, 42);
});

test('쇼츠는 remove로 뺄 수 있다', async () => {
  await bpost({date: '2026-12-18', short: {id: 'a'}});
  await bpost({date: '2026-12-18', short: {id: 'b'}});
  await bpost({date: '2026-12-18', short: {id: 'a', remove: true}});
  assert.deepEqual((await entry()).shorts.map((s) => s.id), ['b']);
});

test('쇼츠는 판에 딸리고, 새 판은 쇼츠 없이 시작한다', async () => {
  await bpost({date: '2026-12-18', version: 'new', info: {title: '뉴스'}});
  await bpost({date: '2026-12-18', version: 1, short: {id: 'a', status: 'done'}});
  await bpost({date: '2026-12-18', version: 'new', run: {status: 'running'}});
  const b = await entry();
  assert.equal(b.shorts, undefined);
  assert.equal(b.versions[0].info.shorts.length, 1);
});

test('잘못된 쇼츠는 받지 않는다', async () => {
  for (const s of [null, 'x', {}, {id: 'A B'}, {id: 'x'.repeat(21)}, {id: 'a', title: 'x'.repeat(61)}, {id: 'a', youtube: 'https://evil.test/x'},
    {id: 'a', visibility: 'private'}, {id: 'a', seconds: -1}, {id: 'a', seconds: 601}, {id: 'a', status: 'gone'}, {id: 'a', planned: '내일'}, {id: 'a', posted: 3}, {id: 'a', from: 'x'.repeat(41)}])
    assert.equal((await bpost({date: '2026-12-18', short: s})).status, 400, JSON.stringify(s));
  assert.equal((await bpost({date: '2026-12-18', info: {shorts: [{id: 'a', youtube: 'https://evil.test/x'}]}})).status, 400);
});

test('편·판마다 쇼츠는 30개까지', async () => {
  for (let i = 0; i < 30; i++) assert.equal((await bpost({date: '2026-12-18', short: {id: 's' + i}})).status, 200);
  assert.equal((await bpost({date: '2026-12-18', short: {id: 's30'}})).status, 400);
  assert.equal((await bpost({date: '2026-12-18', short: {id: 's3', status: 'done'}})).status, 200);
});

test('본편 없이 쇼츠만 담는 편(show: shorts)도 목록에 나온다', async () => {
  assert.equal((await bpost({date: '2026-12-18', show: 'shorts', short: {id: 's1', title: '따로 만든 쇼츠', status: 'making'}})).status, 200);
  const b = await entry('shorts');
  assert.equal(b.show, 'shorts');
  assert.equal(b.date, '2026-12-18-shorts');
  assert.deepEqual(b.shorts.map((s) => s.id), ['s1']);
});

test('만든 모델 models는 통째로 바뀌고, 새 판은 이어받는다', async () => {
  const m1 = [{role: '목소리', name: 'Qwen3-TTS'}, {role: '음악', name: 'ACE-Step 1.5'}];
  await bpost({date: '2026-12-18', version: 'new', info: {title: '뉴스', models: m1}});
  await bpost({date: '2026-12-18', version: 1, info: {models: [m1[0]]}});
  assert.deepEqual((await entry()).models, [m1[0]]);
  await bpost({date: '2026-12-18', version: 'new', run: {status: 'running'}});
  assert.deepEqual((await entry()).models, [m1[0]]);
});

test('잘못된 models는 받지 않는다', async () => {
  const ok = {role: '원고', name: 'Claude API'};
  for (const m of ['x', {}, [null], [{role: '원고'}], [{name: 'x'}], [{role: 'x'.repeat(21), name: 'a'}], [{role: 'a', name: 'x'.repeat(41)}], [{role: 'a', name: 3}], Array(13).fill(ok)])
    assert.equal((await bpost({date: '2026-12-18', info: {models: m}})).status, 400, JSON.stringify(m));
  assert.equal((await bpost({date: '2026-12-18', info: {models: Array(12).fill(ok)}})).status, 200);
  assert.equal((await bpost({date: '2026-12-18', info: {models: []}})).status, 200);
});
