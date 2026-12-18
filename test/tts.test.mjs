// 일일 보고 읽어주기 서버(/api/tts). 실행: node --test test/
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {onRequest as api} from '../functions/api/[[path]].js';
import {TTS_VOICES} from '../lib/server.js';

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
let env, calls, upstream;
beforeEach(() => {
  env = {DB: fakeD1(), HUB_PASSWORD: 'pw-123', GOOGLE_TTS_KEY: 'g-key'};
  calls = [];
  upstream = async () => new Response(JSON.stringify({audioContent: 'QUJD'}), {headers: {'content-type': 'application/json'}});
  globalThis.fetch = async (url, init) => { calls.push({url: String(url), init}); return upstream(String(url), init); };
});
function ctx(path, {method = 'GET', body, cookie} = {}) {
  const h = new Headers({'cf-connecting-ip': '1.2.3.4'});
  if (cookie) h.set('cookie', cookie);
  const request = new Request(ORIGIN + path, {method, headers: h, body: body == null ? undefined : JSON.stringify(body)});
  const segs = path.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  return {request, env, params: {path: segs}, waitUntil: () => {}};
}
async function cookie() {
  const r = await api(ctx('/api/login', {method: 'POST', body: {password: 'pw-123'}}));
  return r.headers.get('set-cookie').split(';')[0];
}
const tts = async (body, c) => api(ctx('/api/tts', {method: 'POST', body, cookie: c === undefined ? await cookie() : c}));
const err = async (r) => (await r.json()).error.type;
const monthChars = () => { const r = env.DB._sql.prepare('SELECT chars FROM tts_usage').get(); return r ? r.chars : 0; };

test('암호 없는 기기는 401', async () => {
  const r = await tts({text: '안녕', voice: 'f1'}, '');
  assert.equal(r.status, 401);
  assert.equal(calls.length, 0);
});

test('구글 키가 없으면 503 hub_setup', async () => {
  delete env.GOOGLE_TTS_KEY;
  const r = await tts({text: '안녕', voice: 'f1'});
  assert.equal(r.status, 503);
  assert.equal(await err(r), 'hub_setup');
});

test('목소리·글이 잘못되면 400', async () => {
  for (const b of [{text: '안녕', voice: 'nope'}, {text: '   ', voice: 'f1'}, {text: '가'.repeat(1001), voice: 'f1'}, {voice: 'f1'}]) {
    const r = await tts(b);
    assert.equal(r.status, 400, JSON.stringify(b).slice(0, 40));
  }
  assert.equal(calls.length, 0);
});

test('처음엔 구글로 만들고, 같은 글은 저장된 소리를 준다', async () => {
  const r1 = await tts({text: '오늘의 보고입니다.', voice: 'm1'});
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), {audio: 'QUJD', cached: false});
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.match(c.url, /^https:\/\/texttospeech\.googleapis\.com\/v1\/text:synthesize$/);
  assert.equal(c.init.headers['x-goog-api-key'], 'g-key');
  const sent = JSON.parse(c.init.body);
  assert.equal(sent.input.text, '오늘의 보고입니다.');
  assert.equal(sent.voice.name, 'ko-KR-Chirp3-HD-' + TTS_VOICES.m1);
  assert.equal(sent.voice.languageCode, 'ko-KR');
  assert.equal(sent.audioConfig.audioEncoding, 'MP3');
  assert.equal(monthChars(), 10);

  const r2 = await tts({text: '오늘의 보고입니다.', voice: 'm1'});
  assert.deepEqual(await r2.json(), {audio: 'QUJD', cached: true});
  assert.equal(calls.length, 1);
  assert.equal(monthChars(), 10);

  await tts({text: '오늘의 보고입니다.', voice: 'f1'}); // 목소리가 다르면 따로 만든다
  assert.equal(calls.length, 2);
});

test('한 달 한도를 넘기면 429 hub_budget, 구글을 부르지 않는다', async () => {
  env.TTS_MONTH_CHARS = '10';
  assert.equal((await tts({text: '가나다라마바사아자차', voice: 'f1'})).status, 200);
  const r = await tts({text: '하나 더', voice: 'f1'});
  assert.equal(r.status, 429);
  assert.equal(await err(r), 'hub_budget');
  assert.equal(calls.length, 1);
});

test('구글이 키를 거절하면 502 hub_setup, 글자 수는 돌려놓는다', async () => {
  upstream = async () => new Response('{"error":{"message":"API key not valid"}}', {status: 403});
  const r = await tts({text: '안녕하세요', voice: 'f1'});
  assert.equal(r.status, 502);
  assert.equal(await err(r), 'hub_setup');
  assert.equal(monthChars(), 0);
});

test('구글 다른 오류는 502 api_error, 저장하지 않는다', async () => {
  upstream = async () => new Response('busy', {status: 500});
  const r = await tts({text: '안녕하세요', voice: 'f1'});
  assert.equal(r.status, 502);
  assert.equal(await err(r), 'api_error');
  upstream = async () => new Response(JSON.stringify({audioContent: 'WFla'}));
  assert.deepEqual(await (await tts({text: '안녕하세요', voice: 'f1'})).json(), {audio: 'WFla', cached: false});
});

test('지금 달 사용량을 보여 준다', async () => {
  await tts({text: '안녕하세요', voice: 'f1'});
  const r = await api(ctx('/api/tts', {cookie: await cookie()}));
  const j = await r.json();
  assert.equal(j.chars, 5);
  assert.equal(j.limit, 800000);
  assert.deepEqual(Object.keys(j.voices), Object.keys(TTS_VOICES));
});
