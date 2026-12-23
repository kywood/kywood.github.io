// 공부 주제 등록: 서버(lib/topics.js)와 단원 그리기(hub/study/topics.js).  실행: node --test test/
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {onRequest as api} from '../functions/api/[[path]].js';
import '../hub/study/topics.js';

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
let env, cookie;
function call(method, path, body, c = cookie) {
  const headers = new Headers({'content-type': 'application/json'});
  if (c) headers.set('cookie', c);
  const request = new Request(ORIGIN + path, {method, headers, body: body == null ? undefined : JSON.stringify(body)});
  return api({request, env, params: {path: path.replace('/api/', '').split('/')}, waitUntil: () => {}});
}
beforeEach(async () => {
  env = {DB: fakeD1(), HUB_PASSWORD: 'pw-123'};
  const r = await call('POST', '/api/login', {password: 'pw-123'}, '');
  cookie = r.headers.get('set-cookie').split(';')[0];
});

const info = (o = {}) => ({title: 'Docker 기초', desc: '상자를 켜고 꺼 봐요.', why: '회사 배포', units: ['켜 보기', '만들기', '남기기', '올리기'].map((title) => ({title, goal: title + ' 배워요'})), ...o});
const unit = (o = {}) => ({
  goal: '상자를 켜요', need: ['Docker Desktop 켜 두기'],
  steps: [
    {title: '확인', text: '한 번 켜 봐요.', shell: 'ubuntu', cmd: 'docker run --rm hello-world', out: 'Hello from Docker!', stuck: [{when: 'Cannot connect', fix: 'Docker Desktop을 켜요.'}]},
    {title: '지우기', text: '끝내요.', shell: 'none', cmd: '', out: '', stuck: []}
  ],
  sections: [{title: '왜 쓰나', text: '첫 문단\n\n둘째 문단', table: null}],
  terms: [{name: '이미지', desc: '상자의 원본'}],
  quiz: [{q: '원본은?', options: ['이미지', '포트'], answer: 0, why: '원본이라서요.'}],
  task: '하나 더 켜 보세요.', sources: [{title: '공식 안내', url: 'https://docs.docker.com/get-started/'}], ...o
});
const make = async (i = info(), u = unit()) => { const r = await call('POST', '/api/topics', {info: i, unit: u}); assert.equal(r.status, 200); return (await r.json()).id; };

test('암호 없는 기기는 주제를 등록하거나 단원을 붙이지 못한다', async () => {
  const id = await make();
  for (const p of ['/api/topics', '/api/topics/' + id]) {
    const r = await call('POST', p, {info: info(), n: 2, unit: unit()}, '');
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error.type, 'hub_locked');
  }
});

test('등록하면 목록에 최근 것부터 나오고 만든 단원에만 단계가 붙는다', async () => {
  await make(info({title: '먼저'}));
  const id = await make();
  const {topics} = await (await call('GET', '/api/topics')).json();
  assert.deepEqual(topics.map((t) => t.title), ['Docker 기초', '먼저']);
  assert.equal(topics[0].id, id);
  assert.match(id, /^[a-z0-9-]{1,40}$/);
  assert.deepEqual(topics[0].weeks[0], {n: 1, title: '켜 보기', steps: ['u1-1', 'u1-2', 'u1-done']});
  assert.deepEqual(topics[0].weeks[1], {n: 2, title: '만들기'});
});

test('배우는 이유는 암호 넣은 기기에만 보인다', async () => {
  const id = await make();
  const get = async (c) => (await call('GET', '/api/topics/' + id, null, c)).json();
  assert.equal((await get(cookie)).info.why, '회사 배포');
  assert.equal((await get('')).info.why, '');
  assert.equal((await get('')).info.title, 'Docker 기초');
  assert.ok(!JSON.stringify(await (await call('GET', '/api/topics', null, '')).json()).includes('회사 배포'));
});

test('다음 단원은 차례대로 하나씩만 붙고 이미 있는 단원은 덮지 않는다', async () => {
  const id = await make();
  const add = async (n, goal) => (await call('POST', '/api/topics/' + id, {n, unit: unit({goal})})).status;
  assert.equal(await add(3, '건너뜀'), 400);
  assert.equal(await add(1, '덮기'), 409);
  assert.equal(await add(2, '둘째'), 200);
  const t = await (await call('GET', '/api/topics/' + id)).json();
  assert.equal(t.units[1].goal, '상자를 켜요');
  assert.equal(t.units[2].goal, '둘째');
  assert.equal(await add(3, 'ㄱ'), 200);
  assert.equal(await add(4, 'ㄴ'), 200);
  assert.equal(await add(5, '차례 밖'), 400);
});

test('없는 주제는 404', async () => {
  assert.equal((await call('GET', '/api/topics/t-none')).status, 404);
  assert.equal((await call('POST', '/api/topics/t-none', {n: 2, unit: unit()})).status, 404);
});

test('모양이 틀린 차례와 단원은 저장하지 않는다', async () => {
  const bads = [
    [info({title: ' '}), unit()], [info({units: []}), unit()], [info({units: info().units.slice(0, 1)}), unit()],
    [info(), null], [info(), unit({steps: [], sections: []})], [info(), unit({steps: [{title: '', text: ''}]})],
    [info(), unit({quiz: [{q: 'q', options: ['a', 'b'], answer: 2, why: ''}]})],
    [info(), unit({steps: [{title: 'a', text: 'b', shell: 'cmd.exe', cmd: 'x', out: '', stuck: []}]})],
    [info(), unit({goal: 'x'.repeat(5000)})]
  ];
  for (const [i, u] of bads) assert.equal((await call('POST', '/api/topics', {info: i, unit: u})).status, 400, JSON.stringify([i, u]).slice(0, 200));
  assert.deepEqual((await (await call('GET', '/api/topics')).json()).topics, []);
});

test('https가 아닌 자료 링크와 모르는 칸은 버린다', async () => {
  const id = await make(info(), unit({html: '<b>', sources: [{title: '나쁨', url: 'javascript:alert(1)'}, {title: '좋음', url: 'https://a.com/'}]}));
  const u = (await (await call('GET', '/api/topics/' + id)).json()).units[1];
  assert.deepEqual(u.sources, [{title: '좋음', url: 'https://a.com/'}]);
  assert.equal('html' in u, false);
});

// ---------- 화면 ----------
const draw = (units, o = {}) => globalThis.hubTopics.pageHtml({id: 't-1', info: info(), units, ...o});

test('화면의 체크 단계 이름이 서버 목록과 같다', async () => {
  const id = await make();
  const {topics} = await (await call('GET', '/api/topics')).json();
  const t = await (await call('GET', '/api/topics/' + id)).json();
  const steps = [...draw(t.units).matchAll(/data-step="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(steps, topics[0].weeks[0].steps);
});

test('AI가 쓴 글에 든 태그는 글자로만 나온다', () => {
  const x = '<img src=x onerror=alert(1)>';
  const html = draw({1: unit({goal: x, task: x, need: [x], steps: [{title: x, text: x, shell: 'ubuntu', cmd: x, out: x, stuck: [{when: x, fix: x}]}],
    sections: [{title: x, text: x, table: {head: [x], rows: [[x]]}}], terms: [{name: x, desc: x}], quiz: [{q: x, options: [x, x], answer: 0, why: x}], sources: [{title: x, url: 'https://a.com/"onclick="x'}]})},
  {info: info({title: x, why: x, units: [{title: x, goal: x}, {title: x, goal: x}]})});
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('"onclick='));
});

test('다음에 만들 단원에만 만들기 버튼이 있다', () => {
  assert.deepEqual([...draw({1: unit()}).matchAll(/data-make="(\d+)"/g)].map((m) => m[1]), ['2', '2']);
  const all = {1: unit(), 2: unit(), 3: unit(), 4: unit()};
  assert.ok(!draw(all).includes('data-make'));
});

// ---------- 만들기 (가짜 Claude 응답) ----------
const sse = (blocks, stop) => {
  const ev = [{type: 'message_start', message: {role: 'assistant', usage: {input_tokens: 1000}}}];
  blocks.forEach((b, i) => {
    ev.push({type: 'content_block_start', index: i, content_block: b.input ? {...b, input: {}} : b});
    if (b.input) ev.push({type: 'content_block_delta', index: i, delta: {type: 'input_json_delta', partial_json: JSON.stringify(b.input)}});
    ev.push({type: 'content_block_stop', index: i});
  });
  if (stop) ev.push({type: 'message_delta', delta: {stop_reason: stop}, usage: {output_tokens: 1000}});
  return new Response(ev.map((e) => 'event: x\ndata: ' + JSON.stringify(e) + '\n\n').join(''));
};
const use = (name, input) => ({type: 'tool_use', id: name + '1', name, input});
const outline = () => { const {why, ...o} = info(); return o; };
async function gen(replies, opt = {topic: 'Docker', why: ''}) {
  const sent = [];
  globalThis.fetch = async (u, i) => { sent.push(JSON.parse(i.body)); return replies.shift(); };
  const seen = [];
  const out = await globalThis.hubTopics.generate(opt, null, (s) => seen.push(s.stage));
  return {out, sent, seen};
}

test('차례를 넘기면 답을 돌려주고 이어서 1단원을 받는다', async () => {
  const {out, sent, seen} = await gen([sse([use('save_outline', outline())], 'tool_use'), sse([use('save_unit', unit())], 'tool_use')]);
  assert.equal(out.info.title, 'Docker 기초');
  assert.equal(out.unit.goal, '상자를 켜요');
  assert.equal(sent[1].messages.at(-1).content[0].tool_use_id, 'save_outline1');
  assert.ok(seen.includes('outline'));
  assert.ok(Math.abs(out.usd - (2000 * 4 + 2000 * 20) / 1e6) < 1e-9);
});

test('다음 단원 만들기는 차례 도구 없이 그 단원만 받는다', async () => {
  const {out, sent} = await gen([sse([use('save_unit', unit())], 'tool_use')], {info: info(), n: 2, made: {1: unit()}});
  assert.equal(out.unit.goal, '상자를 켜요');
  assert.ok(!sent[0].tools.some((t) => t.name === 'save_outline'));
  assert.match(sent[0].messages[0].content[0].text, /2단원/);
});

test('중간에 끊긴 응답은 저장하지 않고 알려 준다', async () => {
  await assert.rejects(gen([sse([use('save_outline', outline())], null)]), /끊겼어요/);
});

test('서버가 모양이 틀렸다고 하면 한 번 고쳐 받아 다시 저장한다', async () => {
  const replies = [sse([use('save_outline', outline()), use('save_unit', unit({goal: ''}))], 'tool_use'), sse([use('save_unit', unit())], 'tool_use')];
  const sent = [];
  globalThis.fetch = async (u, i) => { sent.push(JSON.parse(i.body)); return replies.shift(); };
  const out = await globalThis.hubTopics.generate({topic: 'Docker', why: ''}, null, () => {}, async (i, u) => {
    const r = await call('POST', '/api/topics', {info: i, unit: u});
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error.message), {status: r.status});
    return j.id;
  });
  assert.match(out.saved, /^t-/);
  const fix = sent[1].messages.at(-1).content.find((c) => c.is_error);
  assert.equal(fix.tool_use_id, 'save_unit1');
});

test('검색 도구가 한 번에 넘긴 입력도 다음 요청에 그대로 돌려준다', async () => {
  // 검색을 코드 실행 안에서 부르면 입력이 조각(input_json_delta) 없이 content_block_start에 다 들어 온다.
  const search = {type: 'server_tool_use', id: 's1', name: 'web_search', input: {query: 'A2A'}, caller: {type: 'code_execution_20260120', tool_id: 'c1'}};
  const ev = [
    {type: 'message_start', message: {role: 'assistant', usage: {}}},
    {type: 'content_block_start', index: 0, content_block: search}, {type: 'content_block_stop', index: 0},
    {type: 'content_block_start', index: 1, content_block: {type: 'tool_use', id: 'o1', name: 'save_outline', input: {}}},
    {type: 'content_block_delta', index: 1, delta: {type: 'input_json_delta', partial_json: JSON.stringify(outline())}}, {type: 'content_block_stop', index: 1},
    {type: 'message_delta', delta: {stop_reason: 'tool_use'}, usage: {}}
  ];
  const first = new Response(ev.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''));
  const {sent} = await gen([first, sse([use('save_unit', unit())], 'tool_use')]);
  assert.deepEqual(sent[1].messages[1].content[0], search);
});
