// 방송국 앵커·세트(lib/studio.js) — 실제 SQLite로 흉내 낸 D1 위에서.  실행: node --test test/
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import * as T from '../lib/studio.js';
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
const ORIGIN = 'https://wood-hub.pages.dev', TOKEN = 'bc-token-1';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const WEBP = new Uint8Array([...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8 '), 1]);
let env, wx, wxCalls;
function hourly(day, codes) {
  const time = [], weather_code = [], temperature_2m = [];
  for (let h = 0; h < 24; h++) { time.push(`${day}T${String(h).padStart(2, '0')}:00`); weather_code.push(codes[h] ?? 0); temperature_2m.push(h); }
  return {hourly: {time, weather_code, temperature_2m}, daily: {time: [day], temperature_2m_max: [7.1], temperature_2m_min: [2]}};
}
beforeEach(() => {
  env = {DB: fakeD1(), HUB_PASSWORD: 'pw-123', HUB_BROADCAST_TOKEN: TOKEN, ASSETS: {fetch: async () => new Response('no', {status: 404})}};
  // 아침(6~9시)은 비, 오후는 맑음
  wx = (day) => hourly(day, {6: 61, 7: 63, 8: 3, 9: 3, 15: 0});
  wxCalls = 0;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    assert.equal(u.hostname, 'api.open-meteo.com');
    wxCalls++;
    const body = wx(u.searchParams.get('start_date'));
    return body ? new Response(JSON.stringify(body)) : new Response('x', {status: 500});
  };
});
function ctx(path, {method = 'GET', body, headers = {}} = {}) {
  const request = new Request(ORIGIN + path, {method, headers: new Headers({'cf-connecting-ip': '1.2.3.4', ...headers}),
    body: body == null ? undefined : body instanceof Uint8Array || typeof body === 'string' ? body : JSON.stringify(body)});
  const segs = path.split('?')[0].replace(/^\/api\/?/, '').split('/').filter(Boolean);
  return {request, env, params: {path: segs}, waitUntil: () => {}};
}
const key = {authorization: 'Bearer ' + TOKEN};
const put = (p, bytes, h = key) => api(ctx('/api/broadcast/asset/' + p, {method: 'PUT', body: bytes, headers: h}));
const studio = async (q = '') => (await api(ctx('/api/broadcast/studio' + q))).json();
async function cookie() {
  const r = await api(ctx('/api/login', {method: 'POST', body: {password: 'pw-123'}}));
  return {cookie: r.headers.get('set-cookie').split(';')[0]};
}
const conf = async (b, h) => api(ctx('/api/broadcast/studio', {method: 'POST', body: b, headers: {'content-type': 'application/json', ...(h || await cookie())}}));

test('단계 계산: 70일·5단계면 14일마다 한 단계, 시작 전 1, 끝난 뒤 5', () => {
  const s = (e) => T.stageIndex(e, 5, 70);
  assert.deepEqual([s(-3), s(0), s(13), s(14), s(28), s(69), s(70), s(500)], [1, 1, 1, 2, 3, 5, 5, 5]);
  assert.deepEqual([1, 2, 3, 4, 5].map((k) => T.stageFrom(k, 5, 70)), [0, 14, 28, 42, 56]);
  assert.equal(T.stageIndex(10, 4, 0), 1); // 기간이 없으면 1단계
});

test('날씨 코드 → 배경 칸', () => {
  assert.deepEqual([0, 1, 2, 3, 45, 51, 63, 81, 95, 71, 75, 85, null].map(T.weatherKey),
    ['clear', 'clear', 'clear', 'cloudy', 'cloudy', 'rain', 'rain', 'rain', 'rain', 'snow', 'snow', 'snow', 'clear']);
});

test('아침 6~9시 날씨로 고른다: 눈 > 비 > 흐림 절반 이상 > 맑음', () => {
  assert.equal(T.morningKey([0, 0, 0, 71]), 'snow');
  assert.equal(T.morningKey([0, 61, 3, 3]), 'rain');
  assert.equal(T.morningKey([0, 0, 3, 45]), 'cloudy');
  assert.equal(T.morningKey([0, 1, 2, 3]), 'clear');
  assert.equal(T.morningKey([]), null);
});

test('오후에만 오는 비는 아침 배경에 쓰지 않는다', async () => {
  await put('news/set/rain', PNG); await put('news/set/clear', PNG);
  wx = (day) => hourly(day, {6: 0, 7: 1, 8: 0, 9: 2, 14: 63, 15: 63});
  const s = await studio('?show=news&date=2026-12-18');
  assert.equal(s.set.weather.key, 'clear'); assert.equal(s.set.key, 'clear');
  assert.equal(s.set.weather.temp_morning, 7.5);
});

test('시작 날짜·기간·고정은 두 편이 같이 쓴다. 단계 수는 많이 올린 편, 없는 단계는 아래 단계 그림', async () => {
  for (const k of [1, 2, 3, 4, 5]) await put('news/anchor/' + k, PNG);
  for (const k of [1, 2, 4]) await put('gitrank/anchor/' + k, JPG);
  await conf({show: 'news', start: '2026-12-01', period: {n: 70, unit: 'day'}});
  let g = await studio('?show=gitrank&date=2026-12-29');
  assert.equal(g.anchor.stage, 3); assert.equal(g.anchor.stages, 5); assert.equal(g.anchor.used_stage, 2);
  assert.match(g.anchor.url, /\/gitrank\/anchor\/2\?v=/);
  assert.deepEqual(g.anchor.all.map((x) => !!x.url), [true, true, false, true, false]);
  await conf({show: 'gitrank', lock: 4});
  assert.equal((await studio('?show=news&date=2026-12-29')).anchor.stage, 4);
  assert.equal((await studio('?show=gitrank&date=2026-12-29')).anchor.used_stage, 4);
});

test('배경 자동/수동은 편마다 따로', async () => {
  await conf({show: 'news', set_mode: 'manual', set_pick: 'snow'});
  assert.equal((await studio('?show=gitrank&date=2026-12-18')).set.mode, 'auto');
});

test('그림 올리기는 방송국 열쇠나 기기 암호가 있어야 한다', async () => {
  assert.equal((await put('news/anchor/1', PNG, {})).status, 401);
  assert.equal((await put('news/anchor/1', PNG, {authorization: 'Bearer wrong'})).status, 401);
  assert.equal((await put('news/anchor/1', PNG)).status, 200);
  assert.equal((await put('news/anchor/2', PNG, await cookie())).status, 200);
});

test('올린 그림은 열쇠 없이 그 형식 그대로 읽히고, 지문(v)이 맞으면 오래 캐시한다', async () => {
  const j = await (await put('gitrank/set/rain', JPG)).json();
  assert.match(j.url, /^\/api\/broadcast\/asset\/gitrank\/set\/rain\?v=[0-9a-f]{12}$/);
  const r = await api(ctx(j.url));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.match(r.headers.get('cache-control'), /immutable/);
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), JPG);
  assert.match((await api(ctx('/api/broadcast/asset/gitrank/set/rain'))).headers.get('cache-control'), /max-age=60/);
  assert.equal((await put('news/set/snow', WEBP)).status, 200);
});

test('그림이 아니거나 1.5MB가 넘거나 칸이 틀리면 400', async () => {
  assert.equal((await put('news/anchor/1', new TextEncoder().encode('<svg onload=alert(1)>'))).status, 400);
  assert.equal((await put('news/anchor/1', new Uint8Array(T.MAX_BYTES + 1).fill(0x89))).status, 400);
  assert.equal((await put('news/anchor/9', PNG)).status, 400);
  assert.equal((await put('news/set/fog', PNG)).status, 400);
  assert.equal((await put('NEWS/set/rain', PNG)).status, 400);
  assert.equal((await put('news/face/1', PNG)).status, 400);
});

test('같은 칸에 다시 올리면 바뀌고, DELETE로 뺀다', async () => {
  const a = await (await put('news/anchor/1', PNG)).json();
  const b = await (await put('news/anchor/1', JPG)).json();
  assert.notEqual(a.url, b.url);
  assert.equal((await studio('?show=news')).anchor.stages, 1);
  assert.equal((await api(ctx('/api/broadcast/asset/news/anchor/1', {method: 'DELETE', headers: key}))).status, 200);
  assert.equal((await studio('?show=news')).anchor.stages, 0);
  assert.equal((await api(ctx('/api/broadcast/asset/news/anchor/1'))).status, 404);
});

test('설정 읽기는 공개: 시작 날짜·기간으로 그날 단계와 그림 주소를 준다', async () => {
  for (const k of [1, 2, 3, 4, 5]) await put('news/anchor/' + k, PNG);
  assert.equal((await conf({show: 'news', start: '2026-12-01', period: {n: 10, unit: 'week'}})).status, 200);
  const s = await studio('?show=news&date=2026-12-29');
  assert.equal(s.anchor.stage, 3);
  assert.equal(s.anchor.period_days, 70);
  assert.equal(s.anchor.day, 28);
  assert.match(s.anchor.url, /^https:\/\/wood-hub\.pages\.dev\/api\/broadcast\/asset\/news\/anchor\/3\?v=/);
  assert.deepEqual(s.anchor.all.map((x) => x.from), ['2026-12-01', '2026-12-15', '2026-12-29', '2027-01-12', '2027-01-26']);
  assert.equal((await studio('?show=news&date=2027-03-01')).anchor.stage, 5);
  assert.equal((await studio('?show=news&date=2026-11-20')).anchor.stage, 1);
});

test('단계를 고정하면 날짜와 상관없이 그 단계, null이면 다시 계산', async () => {
  for (const k of [1, 2, 3]) await put('news/anchor/' + k, PNG);
  await conf({show: 'news', start: '2026-12-01', period: {n: 30, unit: 'day'}, lock: 2});
  const s = await studio('?show=news&date=2026-12-01');
  assert.equal(s.anchor.stage, 2); assert.equal(s.anchor.locked, 2);
  await conf({show: 'news', lock: null});
  assert.equal((await studio('?show=news&date=2026-12-01')).anchor.stage, 1);
});

test('세트 자동: 서울 날씨(비)에 맞는 배경, 없으면 맑음, 그것도 없으면 null', async () => {
  assert.equal((await studio('?show=news&date=2026-12-18')).set.url, null);
  await put('news/set/clear', PNG);
  let s = await studio('?show=news&date=2026-12-18');
  assert.equal(s.set.weather.key, 'rain'); assert.equal(s.set.weather.text, '비'); assert.equal(s.set.key, 'clear'); assert.equal(s.set.wanted, 'rain');
  await put('news/set/rain', PNG);
  s = await studio('?show=news&date=2026-12-18');
  assert.equal(s.set.key, 'rain'); assert.equal(s.set.mode, 'auto');
  assert.match(s.set.url, /\/asset\/news\/set\/rain\?v=/);
});

test('세트 수동: 고른 배경을 날씨와 상관없이 쓴다', async () => {
  await put('news/set/rain', PNG); await put('news/set/snow', PNG);
  await conf({show: 'news', set_mode: 'manual', set_pick: 'snow'});
  const s = await studio('?show=news&date=2026-12-18');
  assert.equal(s.set.mode, 'manual'); assert.equal(s.set.key, 'snow');
  assert.equal((await conf({show: 'news', set_pick: 'fog'})).status, 400);
});

test('지난 날 날씨는 한 번 받으면 DB에 두고 다시 받지 않는다. 받기에 실패하면 맑음', async () => {
  await studio('?show=news&date=2026-12-10'); await studio('?show=gitrank&date=2026-12-10');
  assert.equal(wxCalls, 1);
  wx = () => null;
  const s = await studio('?show=news&date=2026-12-11');
  assert.equal(s.set.weather, null); assert.equal(s.set.wanted, 'clear');
  await studio('?show=news&date=2026-12-11');
  assert.equal(wxCalls, 3); // 실패한 날은 저장하지 않아 다시 시도
});

test('show 없이 읽으면 뉴스·깃 랭킹과 설정·그림이 있는 편을 모두 준다', async () => {
  await put('evening/anchor/1', PNG);
  const s = await studio('?date=2026-12-18');
  assert.deepEqual(s.shows.map((x) => x.show), ['news', 'gitrank', 'evening']);
  assert.equal(s.weather.key, 'rain');
});

test('설정 고치기는 기기 암호만, 방송국 열쇠나 잘못된 값은 거절', async () => {
  assert.equal((await conf({show: 'news', lock: 2}, {})).status, 401);
  assert.equal((await conf({show: 'news', lock: 2}, key)).status, 401);
  assert.equal((await conf({show: 'news', period: {n: 0, unit: 'day'}})).status, 400);
  assert.equal((await conf({show: 'news', period: {n: 3, unit: 'month'}})).status, 400);
  assert.equal((await conf({show: 'news', start: '12/01'})).status, 400);
  assert.equal((await conf({show: 'news', lock: 9})).status, 400);
  assert.equal((await conf({show: 'news', set_mode: 'x'})).status, 400);
});

test('방송 보내기에 info.studio(쓴 단계·배경)를 받고, 틀린 값은 400', async () => {
  const send = (info) => api(ctx('/api/broadcast', {method: 'POST', body: {date: '2026-12-18', show: 'gitrank', info}, headers: key}));
  assert.equal((await send({title: 't', studio: {anchor: 3, set: 'rain', weather: '비'}})).status, 200);
  const d = await (await api(ctx('/api/broadcast'))).json();
  assert.deepEqual(d.broadcasts[0].studio, {anchor: 3, set: 'rain', weather: '비'});
  assert.equal((await send({studio: {anchor: 0}})).status, 400);
  assert.equal((await send({studio: {set: 'fog'}})).status, 400);
  assert.equal((await send({studio: 'rain'})).status, 400);
  assert.equal((await send({studio: {anchor: 2, from: 'saved'}})).status, 200);
  assert.equal((await send({studio: {from: 'cache'}})).status, 400);
});

// ---------- 배경·앵커 목록(catalog) ----------
const bgItem = (id, w = null, more = {}) => ({id, name: '', desc: '', file: 'bg/' + id + '.png', active: true, with_anchor: w, ...more});
const catalog = (more = {}) => ({
  schema: 1, updated: '2026-12-30T22:32:00+09:00',
  backgrounds: [bgItem('bg01', null, {name: '서울의 밤', desc: '야경'}), bgItem('bg10', {anchor: 'anchor1', outfit: 'pink'})],
  anchors: [
    {id: 'anchor1', name: '', desc: '이전 앵커', active: true, outfits: [{id: 'pink', name: '', desc: '분홍', file: 'x.png', active: true, cutout: false}]},
    {id: 'anchor2', name: '새봄', desc: '', active: true, outfits: [{id: 'navy', name: '남색', desc: '', file: 'y.png', active: true, cutout: true}]}],
  casting: {news: {bg: 'bg01', anchor: 'anchor2', outfit: 'navy'}, skill: {bg: null, anchor: null, outfit: null}}, ...more});
const NONE = {bg: null, anchor: null, outfit: null};
const putCat = (b, h = key) => api(ctx('/api/broadcast/catalog', {method: 'PUT', body: b, headers: {'content-type': 'application/json', ...h}}));
const getCat = async () => (await api(ctx('/api/broadcast/catalog'))).json();

test('목록: 보내기 전에는 빈 목록을 돌려준다', async () => {
  assert.deepEqual(await getCat(), {updated: null, backgrounds: [], anchors: [], casting: {}});
});

test('목록: 방송국 열쇠로만 보낸다(기기 암호로는 못 보냄)', async () => {
  assert.equal((await putCat(catalog(), {})).status, 401);
  assert.equal((await putCat(catalog(), await cookie())).status, 401);
  assert.equal((await put('lib/bg/bg01', WEBP, await cookie())).status, 401);
});

test('목록: 없는 그림을 missing으로 알려 주고, 앵커가 함께 찍힌 의상은 배경 그림을 쓴다', async () => {
  let r = await putCat(catalog());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), {ok: true, missing: ['bg/bg01', 'bg/bg10', 'outfit/anchor2.navy']});
  assert.equal((await getCat()).backgrounds[0].url, null);
  for (const p of ['bg/bg01', 'bg/bg10', 'outfit/anchor2.navy']) assert.equal((await put('lib/' + p, WEBP)).status, 200, p);
  assert.deepEqual((await (await putCat(catalog())).json()).missing, []);
  const c = await getCat();
  assert.match(c.backgrounds[0].url, /^\/api\/broadcast\/asset\/lib\/bg\/bg01\?v=[0-9a-f]{12}$/);
  assert.match(c.anchors[1].outfits[0].url, /lib\/outfit\/anchor2\.navy\?v=/);
  assert.equal(c.anchors[0].outfits[0].url, c.backgrounds[1].url);
  assert.equal((await api(ctx(c.anchors[1].outfits[0].url))).headers.get('content-type'), 'image/webp');
  assert.deepEqual(c.casting, {...catalog().casting, gitrank: NONE});
  assert.equal(c.updated, '2026-12-30T22:32:00+09:00');
});

test('목록: 모르는 칸과 PC 파일 경로는 저장하지 않는다', async () => {
  const r = await putCat(catalog({secret: 'C:\\Users\\x', backgrounds: [bgItem('bg01', null, {memo: 'C:\\Users\\x'}), bgItem('bg10', {anchor: 'anchor1', outfit: 'pink'})]}));
  assert.equal(r.status, 200);
  assert.doesNotMatch(JSON.stringify(await getCat()), /file|png|Users|memo|secret/);
});

test('목록: 배경이 많이 늘어도 받는다', async () => {
  const many = Array.from({length: 120}, (_, i) => bgItem('n' + i));
  assert.equal((await putCat(catalog({backgrounds: [...catalog().backgrounds, ...many]}))).status, 200);
  assert.equal((await getCat()).backgrounds.length, 122);
});

test('목록: 틀린 모양은 이유와 함께 거절하고 저장된 목록은 그대로 둔다', async () => {
  await putCat(catalog());
  const cast = (news) => catalog({casting: {news}});
  const bads = {
    '글자': 'x', '판 번호': catalog({schema: 2}), '배경 없음': catalog({backgrounds: null}), 'null 항목': catalog({backgrounds: [null]}),
    '배경 id': catalog({backgrounds: [bgItem('BG 1')], casting: {}}), '겹친 id': catalog({backgrounds: [bgItem('bg01'), bgItem('bg01')], casting: {}}),
    '긴 이름': catalog({backgrounds: [bgItem('bg01', null, {name: '가'.repeat(21)})], casting: {}}), '이름이 글자가 아님': catalog({backgrounds: [bgItem('bg01', null, {name: 3})], casting: {}}),
    '없는 앵커가 찍힘': catalog({backgrounds: [bgItem('bg01', {anchor: 'nobody', outfit: 'pink'})], casting: {}}),
    '시각': catalog({updated: '어제'}), '없는 배경': cast({bg: 'bg99', anchor: 'anchor2', outfit: 'navy'}), '없는 의상': cast({bg: 'bg01', anchor: 'anchor2', outfit: 'red'}),
    '일부만 채움': cast({bg: 'bg01', anchor: null, outfit: null}), '찍힌 앵커와 다름': cast({bg: 'bg10', anchor: 'anchor2', outfit: 'navy'}),
    '오려 내지 않은 의상': cast({bg: 'bg01', anchor: 'anchor1', outfit: 'pink'}), '너무 큼': catalog({memo: 'x'.repeat(100 * 1024)})};
  for (const [k, b] of Object.entries(bads)) {
    const r = await putCat(b);
    assert.equal(r.status, 400, k);
    assert.ok((await r.json()).error.message, k);
  }
  assert.equal((await getCat()).backgrounds.length, 2);
});

test('목록 그림: 400KB까지, lib에는 bg·outfit만, 다른 편에는 못 올린다', async () => {
  const big = (n) => { const b = new Uint8Array(n); b.set(WEBP); return b; };
  assert.equal((await put('lib/bg/bg01', big(400 * 1024))).status, 200);
  assert.equal((await put('lib/bg/bg01', big(400 * 1024 + 1))).status, 400);
  for (const p of ['lib/anchor/1', 'lib/set/rain', 'news/bg/bg01', 'lib/outfit/navy', 'lib/outfit/a.b.c', 'lib/bg/BG1']) assert.equal((await put(p, WEBP)).status, 400, p);
});

test('목록을 보내도 앵커·세트 설정의 편 목록에 섞이지 않는다', async () => {
  assert.equal((await put('lib/bg/bg01', WEBP)).status, 200);
  assert.equal((await putCat(catalog())).status, 200);
  assert.deepEqual((await studio()).shows.map((s) => s.show), ['news', 'gitrank']);
  assert.equal((await conf({show: 'lib', set_mode: 'manual'})).status, 400);
});

// ---------- 사이트에서 이름·조합 고치기 ----------
const editCat = async (b, h) => api(ctx('/api/broadcast/catalog', {method: 'POST', body: b, headers: {'content-type': 'application/json', ...(h || await cookie())}}));
const NAVY = {bg: 'bg01', anchor: 'anchor2', outfit: 'navy'}, PINK = {bg: 'bg10', anchor: 'anchor1', outfit: 'pink'};

test('고치기: 기기 암호만. 암호가 없거나 방송국 열쇠면 hub_locked', async () => {
  await putCat(catalog());
  for (const h of [{}, key]) {
    const r = await editCat({casting: {news: PINK}}, h);
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error.type, 'hub_locked');
  }
  assert.deepEqual((await getCat()).casting.news, NAVY);
});

test('고치기: 조합과 이름을 저장하고 바뀐 목록을 돌려준다. 보낸 것만 바뀐다', async () => {
  await putCat(catalog());
  let r = await editCat({casting: {gitrank: PINK}});
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).casting, {news: NAVY, gitrank: PINK, skill: NONE});
  r = await editCat({names: {'bg/bg10': ' 랭킹 방 ', 'anchor/anchor1': '한결', 'outfit/anchor2.navy': '정장'}});
  const c = await r.json();
  assert.deepEqual([c.backgrounds[0].name, c.backgrounds[1].name, c.anchors[0].name, c.anchors[1].name, c.anchors[1].outfits[0].name], ['서울의 밤', '랭킹 방', '한결', '새봄', '정장']);
  assert.deepEqual(c.casting.gitrank, PINK);
  assert.deepEqual(await getCat(), c);
  assert.ok(Date.parse(c.updated) > Date.parse(catalog().updated) || c.updated === catalog().updated);
});

test('고치기: PC가 다시 보내도 사이트에서 정한 이름·조합은 그대로, 정하지 않은 것만 PC 값', async () => {
  await putCat(catalog());
  await editCat({casting: {news: NONE}, names: {'bg/bg01': '한밤'}});
  await putCat(catalog({casting: {news: NAVY, gitrank: PINK}, backgrounds: [bgItem('bg01', null, {name: 'PC 이름'}), bgItem('bg10', {anchor: 'anchor1', outfit: 'pink'}, {name: 'PC 랭킹'}), bgItem('bg14')]}));
  const c = await getCat();
  assert.deepEqual(c.backgrounds.map((x) => x.name), ['한밤', 'PC 랭킹', '']);
  assert.deepEqual(c.casting, {news: NONE, gitrank: PINK, skill: NONE});
});

test('고치기: 이름을 지우면 PC 이름으로 돌아가지 않고 비워진다', async () => {
  await putCat(catalog());
  await editCat({names: {'bg/bg01': ''}});
  assert.equal((await getCat()).backgrounds[0].name, '');
});

test('고치기: PC가 이름·조합 칸 없이 보내도 받는다', async () => {
  const {casting, ...rest} = catalog();
  const strip = ({name, ...x}) => x;
  assert.equal((await putCat({...rest, backgrounds: rest.backgrounds.map(strip), anchors: rest.anchors.map((a) => ({...strip(a), outfits: a.outfits.map(strip)}))})).status, 200);
  assert.deepEqual((await getCat()).casting, {news: NONE, gitrank: NONE, skill: NONE});
});

test('고치기: 조합이 가리키던 항목이 목록에서 사라지면 정하지 않은 것으로 읽는다', async () => {
  await putCat(catalog());
  await editCat({casting: {news: NAVY}});
  await putCat(catalog({backgrounds: [bgItem('bg10', {anchor: 'anchor1', outfit: 'pink'})], casting: {}}));
  assert.deepEqual((await getCat()).casting.news, NONE);
});

test('고치기: 틀린 값은 이유와 함께 거절하고 아무것도 바꾸지 않는다', async () => {
  assert.equal((await editCat({casting: {news: NONE}})).status, 400); // 목록이 아직 없음
  await putCat(catalog());
  const before = await getCat();
  const bads = {'빈 요청': {}, '글자': 'x', '배열': [], '없는 편': {casting: {weather: NAVY}}, '모양': {casting: {news: 'bg01'}}, 'casting 모양': {casting: []}, '없는 배경': {casting: {news: {...NAVY, bg: 'bg99'}}},
    '일부만': {casting: {news: {...NAVY, outfit: null}}}, '못 쓰는 조합': {casting: {news: {...NAVY, bg: 'bg10'}}}, '없는 항목 이름': {names: {'bg/bg99': 'x'}}, '이상한 키': {names: {__proto__x: 'x', constructor: 'y'}},
    '긴 이름': {names: {'bg/bg01': '가'.repeat(21)}}, '글자가 아님': {names: {'bg/bg01': 3}}, '하나만 틀림': {casting: {news: NONE}, names: {'bg/bg99': 'x'}}};
  for (const [k, b] of Object.entries(bads)) {
    const r = await editCat(b);
    assert.equal(r.status, 400, k);
    assert.ok((await r.json()).error.message, k);
  }
  assert.deepEqual(await getCat(), before);
});

test('고친 설정도 앵커·세트 설정의 편 목록에 섞이지 않는다', async () => {
  await putCat(catalog());
  assert.equal((await editCat({casting: {news: NONE}})).status, 200);
  assert.deepEqual((await studio()).shows.map((s) => s.show), ['news', 'gitrank']);
});
