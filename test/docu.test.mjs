// 다큐제작실(lib/docu.js) — 실제 SQLite로 흉내 낸 D1 위에서.  실행: node --test test/
import {test, beforeEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {onRequest as api} from '../functions/api/[[path]].js';
import {WAIT} from '../lib/docu.js';

function fakeD1() {
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => {
    const run = () => { const r = sql.prepare(q).run(...args); return {success: true, meta: {changes: Number(r.changes)}}; };
    return {bind: (...a) => stmt(q, a), run: async () => run(), _exec: run,
      first: async (col) => { const r = sql.prepare(q).get(...args); return r == null ? null : col ? r[col] : r; },
      all: async () => ({results: sql.prepare(q).all(...args)})};
  };
  return {prepare: (q) => stmt(q), batch: async (list) => list.map((s) => s._exec()), _sql: sql};
}
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
// R2 흉내: 길이를 아는 몸만 받고, Range 머리글을 읽는다
function fakeR2() {
  const m = new Map();
  return {_m: m,
    put: async (k, body) => { m.set(k, new Uint8Array(await new Response(body).arrayBuffer())); },
    head: async (k) => m.has(k) ? {size: m.get(k).length} : null,
    delete: async (k) => { m.delete(k); },
    get: async (k, {range} = {}) => {
      const b = m.get(k); if (!b) return null;
      const r = /^bytes=(\d*)-(\d*)$/.exec(range?.get('range') || '');
      if (r && +r[1] >= b.length) throw new Error('get: The requested range is not satisfiable (10039)');
      const at = !r ? {offset: 0, length: b.length} : r[1] === '' ? {suffix: +r[2]} : {offset: +r[1], length: Math.min(r[2] === '' ? b.length : +r[2] + 1, b.length) - r[1]};
      return {size: b.length, httpEtag: '"e"', range: at, body: at.suffix ? b.slice(-at.suffix) : b.slice(at.offset, at.offset + at.length)};
    }};
}
const MP4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 1, 2]);
const film = (t, body = MP4, h = {}) => call('PUT', `/jobs/${t.job}/${t.stage ? 'clips/' + t.stage : 'final'}?rev=${t.rev}`, body, {...PC, 'content-type': 'video/mp4', 'content-length': String(body.length), ...h});
const watch = (path, headers) => { const u = new URL(path, 'https://wood-hub.pages.dev'); return api({request: new Request(u, {headers}), env, params: {path: u.pathname.slice(5).split('/')}, waitUntil: () => {}}); };
let env, cookie;
const PC = {authorization: 'Bearer bc-token-1'};
async function call(method, path, body, headers = {cookie}) {
  const url = 'https://wood-hub.pages.dev/api/docu' + path, raw = body instanceof Uint8Array;
  const request = new Request(url, {method, headers, body: body == null ? undefined : raw ? body : JSON.stringify(body)});
  const r = await api({request, env, params: {path: new URL(url).pathname.replace('/api/', '').split('/')}, waitUntil: () => {}});
  return {status: r.status, type: r.headers.get('content-type'), body: await r.json().catch(() => null)};
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const next = async (b = {}) => ok('POST', '/next', b, PC);
const report = (t, o) => call('POST', `/jobs/${t.job}/report`, {rev: t.rev, ...o}, PC);
const make = async () => (await ok('POST', '/jobs', {topic: 'OpenSpec', note: '야구 이야기로'})).id;
const get = (id) => ok('GET', '/jobs/' + id);
const patch = (id, b) => ok('PATCH', '/jobs/' + id, b);
const ask = (id, b) => ok('POST', `/jobs/${id}/tasks`, b);
const by = (j, s) => j.stages.find((x) => x.id === s);
// 대본을 모두 채운다
async function written(id) {
  await ask(id, {task: 'script'});
  const t = await next();
  const r = await report(t, {result: {say: Object.fromEntries(t.write.map((s) => [s, s + ' 대본'])), sources: [{title: '공식', url: 'https://openspec.dev/'}]}});
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
// 한 단계를 시안까지, 또는 영상까지
async function board(id, s) {
  await ask(id, {task: 'board', stage: s});
  const t = await next();
  await ok('PUT', `/jobs/${id}/pics/${s}?rev=${t.rev}`, PNG, PC);
  assert.equal((await report(t, {result: {}})).status, 200);
}
async function clip(id, s) {
  await ask(id, {task: 'clip', stage: s});
  const t = await next();
  assert.equal((await film(t)).status, 200);
  assert.equal((await report(t, {result: {seconds: 7}})).status, 200);
}
beforeEach(async () => {
  WAIT.total = 0; WAIT.step = 5;
  env = {DB: fakeD1(), DOCU_VIDEO: fakeR2(), HUB_PASSWORD: 'pw-123', HUB_BROADCAST_TOKEN: 'bc-token-1'};
  const r = await api({request: new Request('https://wood-hub.pages.dev/api/login', {method: 'POST', body: '{"password":"pw-123"}'}), env, params: {path: ['login']}});
  cookie = r.headers.get('set-cookie').split(';')[0];
});

test('암호 없는 기기는 보지도 누르지도 못하고, 방송국 열쇠로는 승인할 수 없다', async () => {
  const id = await make();
  for (const h of [{}, PC]) for (const [m, p] of [['GET', '/jobs'], ['GET', '/jobs/' + id], ['POST', '/jobs'], ['PATCH', '/jobs/' + id], ['POST', `/jobs/${id}/tasks`], ['POST', `/jobs/${id}/stop`]]) {
    const r = await call(m, p, m === 'GET' ? null : {}, h);
    assert.equal(r.status, 401, m + ' ' + p);
    assert.equal(r.body.error.type, 'hub_locked');
  }
  for (const [m, p] of [['POST', '/next'], ['PUT', '/recipes/explainer'], ['POST', `/jobs/${id}/report`]]) assert.equal((await call(m, p, {})).status, 401, p);
});

test('새 방송은 일곱 단계 기본 틀로 시작하고 목록에 나온다', async () => {
  const id = await make(), j = await get(id);
  assert.deepEqual(j.stages.map((s) => s.name), ['문제', '이유', '해결책', '개념', '사용법', '장단점', '인사']);
  assert.equal(j.stages.reduce((a, s) => a + s.sec, 0), 99);
  assert.deepEqual([by(j, 'p1').st, by(j, 'p1').bg, j.bg, by(j, 'p2').anchor], ['none', '', 'bg05', true]);
  const l = await ok('GET', '/jobs');
  assert.deepEqual([l.jobs[0].id, l.jobs[0].turn], [id, 'me']);
  assert.equal((await call('POST', '/jobs', {topic: ' '})).status, 400);
});

test('단계를 고치고, 더하고, 옮기고, 뺀다. 뺀 번호는 다시 쓰지 않는다', async () => {
  const id = await make();
  let j = await patch(id, {stage: 'p1', set: {name: '걱정', sec: 18, direction: '크게', bg: 'bg04', refs: 'https://a.b', anchor: true, goal: '새 내용'}});
  assert.deepEqual([by(j, 'p1').name, by(j, 'p1').sec, by(j, 'p1').bg], ['걱정', 18, 'bg04']);
  j = await patch(id, {add: true});
  assert.equal(j.stages.at(-2).id, 'p8');
  j = await patch(id, {remove: 'p8'});
  j = await patch(id, {add: true});
  assert.equal(j.stages.at(-2).id, 'p9');
  j = await patch(id, {order: ['p2', 'p1', 'p3', 'p4', 'p5', 'p6', 'p9', 'p7']});
  assert.equal(j.stages[0].id, 'p2');
  for (const b of [{order: ['p1']}, {stage: 'p1', set: {sec: 0}}, {stage: 'p1', set: {hack: 1}}, {stage: 'zz', set: {sec: 3}}, {stage: 'p1', set: {bg: '../x'}}, {}]) assert.equal((await call('PATCH', '/jobs/' + id, b)).status, 400, JSON.stringify(b));
});

test('고친 틀을 기본으로 저장하면 다음 방송이 그 틀로 시작하고 대본은 따라가지 않는다', async () => {
  const id = await make();
  await patch(id, {remove: 'p6'});
  await patch(id, {stage: 'p1', set: {name: '시작', say: '비밀 대본'}});
  await ok('POST', '/base', {job: id});
  const j = await get(await make());
  assert.deepEqual([j.stages.length, j.stages[0].name, j.stages[0].say], [6, '시작', '']);
});

test('전체 대본: 모든 단계를 주고, 직접 쓴 단계는 빼고 쓰게 한다. 쓰기 전으로 돌릴 수 있다', async () => {
  const id = await make();
  await patch(id, {stage: 'p2', set: {say: '내가 쓴 말'}});
  let j = await ask(id, {task: 'script'});
  assert.deepEqual([by(j, 'p1').st, by(j, 'p2').st], ['mscript', 'none']);
  const t = await next();
  assert.deepEqual([t.job, t.task, t.stage, t.topic, t.note], [id, 'script', null, 'OpenSpec', '야구 이야기로']);
  assert.deepEqual(t.write, ['p1', 'p3', 'p4', 'p5', 'p6', 'p7']);
  assert.equal(t.recipe.stages.length, 7);
  assert.equal(t.recipe.stages[1].say, '내가 쓴 말');
  // 쓰는 중인 글이 화면에 보인다
  assert.equal((await report(t, {partial: {p1: '쓰는 중'}})).status, 200);
  assert.equal(by(await get(id), 'p1').live, '쓰는 중');
  // 빠진 단계나 시키지 않은 단계가 있으면 받지 않는다
  assert.equal((await report(t, {result: {say: {p1: 'x'}, sources: []}})).status, 400);
  const say = Object.fromEntries(t.write.map((s) => [s, s + ' 대본']));
  assert.equal((await report(t, {result: {say: {...say, p2: '덮기'}, sources: []}})).status, 400);
  assert.equal((await report(t, {result: {say, sources: [{title: 'x', url: 'javascript:1'}]}})).status, 400);
  assert.equal((await report(t, {result: {say, sources: [{title: '공식', url: 'https://openspec.dev/', used_for: '순서'}]}})).status, 200);
  j = await get(id);
  assert.deepEqual([by(j, 'p1').say, by(j, 'p2').say, by(j, 'p1').mine, by(j, 'p2').mine], ['p1 대본', '내가 쓴 말', false, true]);
  assert.equal(j.sources[0].url, 'https://openspec.dev/');
  j = await patch(id, {undo: true});
  assert.deepEqual([by(j, 'p1').say, by(j, 'p2').say], ['', '내가 쓴 말']);
});

test('한 단계만 다시 쓰면 그 단계만 바뀌고, 쓰는 동안 다른 단계를 고친 것은 남는다', async () => {
  const id = await make();
  await written(id);
  await ask(id, {task: 'script', stage: 'p3'});
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'script', stage: 'p3'})).status, 409);
  const t = await next();
  assert.deepEqual([t.stage, t.write], ['p3', ['p3']]);
  await patch(id, {stage: 'p1', set: {say: '그 사이 고침'}});
  assert.equal((await report(t, {result: {say: {p3: '새로'}, sources: []}})).status, 200);
  const j = await get(id);
  assert.deepEqual([by(j, 'p1').say, by(j, 'p3').say, by(j, 'p4').say], ['그 사이 고침', '새로', 'p4 대본']);
});

test('시안, 영상, 통과를 거치고 고치면 다시 만들어야 한다고 알린다', async () => {
  const id = await make();
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'board', stage: 'p1'})).status, 400); // 대본이 없다
  await written(id);
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'clip', stage: 'p1'})).status, 400); // 시안이 없다
  await ask(id, {task: 'board', stage: 'p1'});
  let t = await next();
  assert.equal(by(await get(id), 'p1').st, 'mboard');
  assert.equal((await report(t, {result: {}})).status, 400); // 그림이 아직 없다
  assert.equal((await call('PUT', `/jobs/${id}/pics/p1?rev=${t.rev}`, new Uint8Array([1, 2, 3]), PC)).status, 400);
  await ok('PUT', `/jobs/${id}/pics/p1?rev=${t.rev}`, PNG, PC);
  assert.equal((await report(t, {result: {}})).status, 200);
  let s = by(await get(id), 'p1');
  assert.deepEqual([s.st, s.dirty], ['board', false]);
  assert.equal((await call('GET', s.board.replace('/api/docu', ''))).type, 'image/png');
  assert.equal((await call('GET', s.board.replace('/api/docu', ''), null, {})).status, 401);
  assert.equal((await call('PATCH', '/jobs/' + id, {stage: 'p1', ok: true})).status, 400); // 볼 영상이 없다
  await ask(id, {task: 'clip', stage: 'p1'});
  t = await next();
  assert.equal((await report(t, {result: {seconds: 7}})).status, 400); // 영상이 아직 없다
  await film(t);
  assert.equal((await report(t, {result: {seconds: 7, preview: 'https://evil.com/x.mp4'}})).status, 200); // 보낸 주소는 쓰지 않는다
  s = by(await get(id), 'p1');
  assert.deepEqual([s.st, s.clip.preview], ['clip', `/api/docu/jobs/${id}/clips/p1?rev=${t.rev}`]);
  s = by(await patch(id, {stage: 'p1', ok: true}), 'p1');
  assert.equal(s.st, 'ok');
  s = by(await patch(id, {stage: 'p1', set: {direction: '글자 크게'}}), 'p1');
  assert.deepEqual([s.st, s.dirty], ['clip', true]);
  s = by(await patch(id, {stage: 'p1', set: {direction: ''}}), 'p1');
  assert.deepEqual([s.st, s.dirty], ['ok', false]); // 되돌리면 그 영상 그대로다
});

test('단계 영상이 모두 나와야 이어 붙이고, 완성본이 있어야 올린다', async () => {
  const id = await make();
  for (const p of ['p3', 'p4', 'p5', 'p6', 'p7']) await patch(id, {remove: p});
  await written(id);
  await board(id, 'p1'); await clip(id, 'p1');
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'final'})).status, 400);
  await board(id, 'p2'); await clip(id, 'p2');
  const yt = {title: '제목', desc: '설명', comment: '댓글', cards: [{at: 36, text: '지난 영상'}], visibility: 'unlisted'}, up = {task: 'upload', yt};
  assert.equal((await call('POST', `/jobs/${id}/tasks`, up)).status, 400);
  let t = await next();
  assert.equal(t.task, 'final');
  const at = `https://wood-hub.pages.dev/api/docu/jobs/${id}/`;
  assert.deepEqual(t.recipe.stages.map((s) => s.clip.replace(/\d+$/, '')), [at + 'clips/p1?rev=', at + 'clips/p2?rev=']);
  assert.equal((await watch(t.recipe.stages[0].clip, PC)).status, 200); // 방송국 열쇠로도 받는다
  await film(t);
  await report(t, {result: {seconds: 20}});
  let j = await get(id);
  assert.deepEqual([j.final.preview, j.final.dirty], [`/api/docu/jobs/${id}/final?rev=${t.rev}`, false]);
  // 단계 하나를 다시 만들면 옛 완성본은 올릴 수 없다
  await clip(id, 'p1');
  assert.equal((await get(id)).final.dirty, true);
  assert.equal((await call('POST', `/jobs/${id}/tasks`, up)).status, 400);
  t = await next();
  await film(t);
  await report(t, {result: {seconds: 20}});
  const last = t.rev;
  assert.equal((await call('POST', `/jobs/${id}/tasks`, up)).status, 400); // 집 PC가 올리기를 받겠다고 하기 전
  await next({tasks: ['upload']});
  assert.equal((await get(id)).uploader, true);
  for (const bad of [{visibility: 'x'}, {title: ' '}, {desc: '<b>'}, {desc: '가'.repeat(1700)}, {cards: [{at: -1, text: ''}]}]) assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'upload', yt: {...yt, ...bad}})).status, 400, JSON.stringify(bad).slice(0, 40));
  await ask(id, up);
  t = await next();
  assert.deepEqual(t.upload, yt);
  assert.equal(t.final, `${at}final?rev=${last}`);
  assert.equal((await report(t, {result: {youtube: 'https://evil.com/a'}})).status, 400);
  assert.equal((await report(t, {result: {youtube: 'https://youtu.be/abc', comment_id: 'Ugx.1_a-b'}})).status, 200);
  j = await get(id);
  assert.equal(j.yt.comment_id, 'Ugx.1_a-b');
  assert.equal(j.youtube, 'https://youtu.be/abc');
  assert.equal((await ok('GET', '/jobs')).jobs[0].turn, 'done');
  assert.equal((await call('PATCH', '/jobs/' + id, {stage: 'p1', set: {sec: 5}})).status, 409); // 닫힌 방송
  // 다시 열면 고칠 수 있고, 올렸던 글과 시각은 그대로 남는다
  const {sent} = j;
  assert.deepEqual([sent.yt, sent.changed, j.open], [yt, false, false]);
  await patch(id, {reopen: true});
  await patch(id, {yt: {title: '새 제목'}});
  j = await get(id);
  assert.deepEqual([j.open, j.yt.title, j.youtube, j.sent], [true, '새 제목', 'https://youtu.be/abc', sent]);
  assert.deepEqual((await ok('GET', '/jobs')).jobs.map((x) => [x.turn, x.text]), [['me', '다시 열어서 고치는 중']]);
  assert.equal((await call('POST', `/jobs/${id}/tasks`, up)).status, 400); // 올린 영상과 같다
  // 고쳐서 새 완성본이 나오면 새 주소로 올리고, 다시 닫힌다
  await ask(id, {task: 'clip', stage: 'p1'});
  assert.equal((await call('PATCH', '/jobs/' + id, {reopen: false})).status, 409); // 만드는 중
  t = await next();
  await film(t);
  await report(t, {result: {seconds: 9}});
  t = await next();
  await film(t);
  await report(t, {result: {seconds: 19}});
  assert.equal((await get(id)).sent.changed, true);
  await patch(id, {reopen: false});
  assert.equal((await call('POST', `/jobs/${id}/tasks`, up)).status, 409); // 닫으면 못 올린다
  await patch(id, {reopen: true});
  await ask(id, {task: 'upload', yt: {...yt, title: '새 제목'}});
  t = await next();
  assert.equal(t.task, 'upload');
  assert.equal((await report(t, {result: {youtube: 'https://youtu.be/new'}})).status, 200);
  j = await get(id);
  assert.deepEqual([j.youtube, j.open, j.sent.yt.title, j.sent.changed, j.yt.comment_id], ['https://youtu.be/new', false, '새 제목', false, null]);
});

test('올린 때를 적기 전에 올린 방송도 다시 열 수 있다', async () => {
  const id = await make();
  assert.equal((await call('PATCH', '/jobs/' + id, {reopen: true})).status, 400); // 올린 적 없음
  env.DB._sql.prepare("UPDATE docu_job SET youtube = 'https://youtu.be/old', updated = '2027-01-02T01:03:30.000Z' WHERE id = ?").run(id);
  await patch(id, {reopen: true});
  await patch(id, {yt: {title: '고침'}});
  const {sent} = await get(id);
  assert.deepEqual([sent.at, sent.yt.title], ['2027-01-02T01:03:30.000Z', 'OpenSpec']);
});

test('할 일은 대본부터 하나씩 나가고, 같은 일이 두 번 나가지 않는다', async () => {
  const id = await make();
  await written(id);
  await ask(id, {task: 'board'}); // 모든 단계
  await ask(id, {task: 'script', stage: 'p1'});
  assert.equal((await next({tasks: ['clip']})).job, null);
  const a = await next(), b = await next(), c = await next({tasks: ['script']});
  assert.deepEqual([a.task, b.task, b.stage, c.job], ['script', 'board', 'p1', null]);
});

test('기다리는 동안 버튼이 눌리면 그 연결로 바로 받는다', async () => {
  const id = await make();
  WAIT.total = 2000;
  const waiting = next(), t0 = Date.now();
  await new Promise((r) => setTimeout(r, 30));
  await ask(id, {task: 'script'});
  assert.equal((await waiting).task, 'script');
  assert.ok(Date.now() - t0 < 1000);
  assert.ok((await ok('GET', '/jobs')).pc); // 집 PC가 연결된 때
});

test('받고 소식이 없으면 다시 나가고, 멈추면 그 뒤 보고는 409', async () => {
  const id = await make();
  await ask(id, {task: 'script'});
  const a = await next();
  assert.equal((await next()).job, null);
  env.DB._sql.exec('UPDATE docu_task SET lease = 0');
  const b = await next();
  assert.equal(b.rev, a.rev);
  const j = await ok('POST', `/jobs/${id}/stop`, {});
  assert.equal(by(j, 'p1').st, 'none');
  assert.equal((await report(b, {partial: {p1: 'x'}})).status, 409);
  assert.equal((await call('POST', '/jobs/d-none/report', {rev: 1}, PC)).status, 404);
});

test('실패하면 이유가 보이고 다시 시킬 수 있다', async () => {
  const id = await make();
  await ask(id, {task: 'script', stage: 'p1'});
  await report(await next(), {error: '로그인이 풀렸어요.'});
  let s = by(await get(id), 'p1');
  assert.deepEqual([s.st, s.error], ['none', '로그인이 풀렸어요.']);
  s = by(await ask(id, {task: 'script', stage: 'p1'}), 'p1');
  assert.deepEqual([s.st, s.error], ['mscript', null]);
});

test('참고 그림은 단계마다 세 장까지, 방송국도 볼 수 있다', async () => {
  const id = await make();
  let j;
  for (let i = 0; i < 3; i++) j = await ok('POST', `/jobs/${id}/refs?stage=p1`, PNG);
  assert.equal(by(j, 'p1').pics.length, 3);
  assert.equal((await call('POST', `/jobs/${id}/refs?stage=p1`, PNG)).status, 400);
  assert.equal((await call('POST', `/jobs/${id}/refs?stage=p2`, new Uint8Array([1]))).status, 400);
  const url = by(j, 'p1').pics[0].url;
  j = await patch(id, {stage: 'p1', unpic: by(j, 'p1').pics[2].id});
  assert.equal(by(j, 'p1').pics.length, 2);
  await ask(id, {task: 'script'});
  const t = await next();
  assert.equal(t.recipe.stages[0].pics[0], 'https://wood-hub.pages.dev' + url);
  assert.equal((await call('GET', url.replace('/api/docu', ''), null, PC)).type, 'image/png');
});

test('레시피를 받으면 새 방송이 그 규칙을 쓰고, 단계는 사이트 것을 지킨다', async () => {
  assert.equal((await call('PUT', '/recipes/explainer', {id: 'explainer', name: '설명', version: 2}, PC)).status, 400);
  await ok('PUT', '/recipes/explainer', {id: 'explainer', name: '설명', version: 2, limits: {max_sec: 120}, voice: {speed: 1.1}, stages: [{id: 'x'}]}, PC);
  const id = await make();
  await ok('PUT', '/recipes/explainer', {id: 'explainer', name: '설명', version: 3, limits: {max_sec: 120}}, PC);
  await ask(id, {task: 'script'});
  const t = await next();
  assert.deepEqual([t.recipe.version, t.recipe.voice.speed, t.recipe.stages.length], [2, 1.1, 7]);
});

test('아침 방송 뒤로 미룬 일은 다음 05:10(KST)까지 안 나가고, 대본은 바로 나간다', async () => {
  const id = await make();
  await written(id);
  mock.timers.enable({apis: ['Date'], now: Date.parse('2026-12-31T13:20:00Z')}); // 22:20 KST
  try {
    assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'script', stage: 'p1', when: 'morning'})).status, 400);
    assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'board', when: 'x'})).status, 400);
    const j = await ask(id, {task: 'board', when: 'morning'});
    assert.deepEqual([by(j, 'p1').st, by(j, 'p1').later], ['mboard', '2026-12-31T20:10:00.000Z']);
    assert.equal((await ok('GET', '/jobs')).jobs[0].text, '아침 방송 뒤에 만들어요');
    assert.equal((await next()).job, null);
    await ask(id, {task: 'script', stage: 'p1'}); // 기다리는 동안에도 다시 쓸 수 있다
    const t = await next();
    assert.equal(t.task, 'script');
    await report(t, {result: {say: {p1: '고친 대본'}, sources: []}});
    mock.timers.setTime(Date.parse('2026-12-31T20:10:01Z'));
    const b = await next();
    assert.deepEqual([b.task, b.stage, b.recipe.stages[0].say], ['board', 'p1', '고친 대본']);
    assert.equal(by(await get(id), 'p2').later, null);
    mock.timers.setTime(Date.parse('2027-01-01T01:00:00Z')); // 10:00 KST면 그다음 날
    const n = await make();
    await patch(n, {stage: 'p1', set: {say: '글'}});
    assert.equal(by(await ask(n, {task: 'board', stage: 'p1', when: 'morning'}), 'p1').later, '2027-01-01T20:10:00.000Z');
  } finally { mock.timers.reset(); }
});

test('미룬 일은 지금 만들기로 바꾸거나 예약만 취소할 수 있고, 멈추기는 예약을 지우지 않는다', async () => {
  const id = await make();
  await written(id);
  await ask(id, {task: 'board', stage: 'p1', when: 'morning'});
  await ask(id, {task: 'board', stage: 'p2'});
  let j = await ok('POST', `/jobs/${id}/stop`, {});
  assert.deepEqual([by(j, 'p1').st, by(j, 'p2').st], ['mboard', 'none']);
  await ask(id, {task: 'board', stage: 'p2'});
  j = await ok('POST', `/jobs/${id}/stop`, {later: true});
  assert.deepEqual([by(j, 'p1').st, by(j, 'p2').st], ['none', 'mboard']);
  assert.equal((await next()).stage, 'p2');
  await ask(id, {task: 'board', stage: 'p1', when: 'morning'});
  j = await ok('POST', `/jobs/${id}/now`, {});
  assert.equal(by(j, 'p1').later, null);
  assert.equal((await next()).stage, 'p1');
});

test('전체 지침(note)을 고치면 다음 대본 일에 고친 글이 나간다', async () => {
  const id = await make();
  assert.equal((await patch(id, {note: '쉬운 말로'})).note, '쉬운 말로');
  assert.equal((await call('PATCH', '/jobs/' + id, {note: 'x'.repeat(1001)})).status, 400);
  await ask(id, {task: 'script'});
  assert.equal((await next()).note, '쉬운 말로');
  assert.equal((await patch(id, {note: ''})).note, '');
});

test('집 PC가 받아 가기 전은 요청 중(wait)이고, 대본만 멈출 수 있다', async () => {
  const id = await make();
  await patch(id, {stage: 'p1', set: {say: '직접 쓴 말'}});
  let j = await ask(id, {task: 'script'});
  assert.deepEqual([by(j, 'p2').st, by(j, 'p2').wait], ['mscript', true]);
  assert.equal((await ok('GET', '/jobs')).jobs[0].text, '집 PC가 받기를 기다리는 중');
  j = await ask(id, {task: 'board', stage: 'p1'});
  const t = await next();
  assert.equal(t.task, 'script');
  j = await get(id);
  assert.deepEqual([by(j, 'p2').wait, by(j, 'p1').wait], [false, true]);
  j = await ok('POST', `/jobs/${id}/stop`, {task: 'script'});
  assert.deepEqual([by(j, 'p2').st, by(j, 'p1').st], ['none', 'mboard']);
  assert.equal((await report(t, {partial: {p2: '글'}})).status, 409);
  await ask(id, {task: 'script'});
  await next();
  env.DB._sql.exec('UPDATE docu_task SET lease = 1'); // 받고 소식이 끊기면 다시 요청 중
  assert.equal(by(await get(id), 'p2').wait, true);
  j = await ok('POST', `/jobs/${id}/stop`, {});
  assert.deepEqual([by(j, 'p2').st, by(j, 'p2').wait], ['none', false]);
});

test('대본부터 시안까지 한 번에: 대본이 끝나면 모든 단계의 시안이 이어서 나간다', async () => {
  const id = await make();
  await patch(id, {stage: 'p1', set: {say: '직접 쓴 말'}});
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'script', stage: 'p2', board: true})).status, 400);
  let j = await ask(id, {task: 'script', board: true});
  assert.equal(j.tasks.script.board, 0);
  let t = await next();
  assert.deepEqual([t.task, t.write.length, 'board' in t], ['script', 6, false]);
  const say = Object.fromEntries(t.write.map((s) => [s, s + ' 대본']));
  assert.equal((await report(t, {result: {say, sources: []}})).status, 200);
  j = await get(id);
  assert.ok(j.stages.every((s) => s.st === 'mboard' && s.wait));
  t = await next();
  assert.deepEqual([t.task, t.stage, t.recipe.stages[1].say], ['board', 'p1', 'p2 대본']);
});

test('한 번에 만들기에서 아침을 고르면 대본은 바로, 시안은 누른 날 기준 다음 아침에 나간다', async () => {
  mock.timers.enable({apis: ['Date'], now: Date.parse('2026-12-31T13:20:00Z')});
  try {
    const go = async () => { const t = await next(); await report(t, {result: {say: Object.fromEntries(t.write.map((s) => [s, '글'])), sources: []}}); return t.job; };
    const a = await make();
    await ask(a, {task: 'script', board: true, when: 'morning'});
    await go();
    assert.equal(by(await get(a), 'p1').later, '2026-12-31T20:10:00.000Z');
    assert.equal((await next()).job, null);
    await ok('POST', `/jobs/${a}/stop`, {later: true});
    const b = await make();
    await ask(b, {task: 'script', board: true, when: 'morning'});
    mock.timers.setTime(Date.parse('2026-12-31T23:00:00Z')); // 집 PC가 아침 8시에야 켜졌다
    await go();
    assert.equal((await next()).task, 'board');
  } finally { mock.timers.reset(); }
});

test('전체 배경: 단계에서 안 골랐으면 전체 배경으로 나가고, 고른 단계는 그대로다', async () => {
  const id = await make();
  await written(id);
  await board(id, 'p1');
  await patch(id, {stage: 'p2', set: {bg: 'bg04'}});
  await board(id, 'p2');
  let j = await patch(id, {bg: 'bg01'});
  assert.deepEqual([j.bg, by(j, 'p1').bg, by(j, 'p2').bg], ['bg01', '', 'bg04']);
  assert.deepEqual([by(j, 'p1').dirty, by(j, 'p2').dirty], [true, false]);
  await ask(id, {task: 'board', stage: 'p3'});
  assert.deepEqual((await next()).recipe.stages.slice(0, 3).map((s) => s.bg), ['bg01', 'bg04', 'bg01']);
  j = await patch(id, {stage: 'p2', set: {bg: ''}});
  assert.equal(by(j, 'p2').bg, '');
  assert.equal((await call('PATCH', '/jobs/' + id, {bg: ''})).status, 400);
  await ok('POST', '/base', {job: id});
  assert.equal((await get(await make())).bg, 'bg01');
});

test('전체 배경이 없던 때의 방송과 기본 틀은 기본 배경 단계를 "안 고름"으로 읽는다', async () => {
  const id = await make();
  await written(id);
  await board(id, 'p1');
  const row = env.DB._sql.prepare('SELECT doc FROM docu_job WHERE id = ?').get(id), doc = JSON.parse(row.doc);
  delete doc.bg; doc.stages.forEach((s, i) => { s.bg = i === 1 ? 'bg04' : 'bg05'; });
  env.DB._sql.prepare('UPDATE docu_job SET doc = ? WHERE id = ?').run(JSON.stringify(doc), id);
  const j = await get(id);
  assert.deepEqual([j.bg, by(j, 'p1').bg, by(j, 'p2').bg, by(j, 'p1').dirty], ['bg05', '', 'bg04', false]);
  env.DB._sql.prepare("INSERT INTO docu_conf (key, val) VALUES ('base', ?)").run(JSON.stringify([{name: '문제', sec: 10, goal: '', anchor: false, bg: 'bg05'}]));
  const n = await get(await make());
  assert.deepEqual([n.bg, n.stages.map((s) => s.bg)], ['bg05', ['']]);
});

test('전체 시안·전체 영상: 없거나 고친 단계만 만들고, 대본은 빈 단계만 쓴다', async () => {
  const id = await make();
  for (const s of ['p4', 'p5', 'p6', 'p7']) await patch(id, {remove: s});
  await written(id);
  for (const s of ['p1', 'p2', 'p3']) await board(id, s);
  await clip(id, 'p3');
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'board'})).status, 400);
  await patch(id, {stage: 'p1', set: {direction: '크게'}});
  let j = await ask(id, {task: 'board'});
  assert.deepEqual(j.stages.map((s) => s.st), ['mboard', 'board', 'clip']);
  await ok('POST', `/jobs/${id}/stop`, {});
  await patch(id, {stage: 'p3', set: {direction: '작게'}});
  j = await ask(id, {task: 'clip'});
  assert.deepEqual(j.stages.map((s) => s.st), ['mclip', 'mclip', 'mclip']);
  await ok('POST', `/jobs/${id}/stop`, {});
  await patch(id, {stage: 'p2', set: {say: ''}});
  await ask(id, {task: 'script', board: true});
  const t = await next();
  assert.deepEqual(t.write, ['p2']); // AI가 써 둔 다른 단계는 그대로
  await report(t, {result: {say: {p2: '새 글'}, sources: []}});
  j = await get(id);
  assert.deepEqual(j.stages.map((s) => s.st), ['mboard', 'mboard', 'clip']);
  assert.equal(by(j, 'p1').say, 'p1 대본');
});

test('전체 영상은 시안이 덜 된 단계도 빼지 않고, 시안이 나온 뒤에 그 영상을 만든다', async () => {
  const id = await make();
  for (const s of ['p4', 'p5', 'p6', 'p7']) await patch(id, {remove: s});
  await written(id);
  await board(id, 'p1');
  await ask(id, {task: 'board', stage: 'p2'});
  const b2 = await next(); // p2 시안은 만드는 중, p3은 시안이 없다
  let j = await ask(id, {task: 'clip'});
  assert.deepEqual(j.stages.map((s) => [s.st, s.then]), [['mclip', false], ['mboard', true], ['mboard', true]]);
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'clip'})).status, 400); // 이미 다 시켰다
  assert.deepEqual([(await next({tasks: ['clip']})).stage, (await next({tasks: ['clip']})).job], ['p1', null]); // 시안이 나오기 전에는 안 나간다
  await ok('PUT', `/jobs/${id}/pics/p2?rev=${b2.rev}`, PNG, PC);
  await report(b2, {result: {}});
  let t = await next({tasks: ['clip']});
  assert.deepEqual([t.task, t.stage], ['clip', 'p2']);
  t = await next();
  assert.deepEqual([t.task, t.stage], ['board', 'p3']);
  await report(t, {error: '그림을 못 그렸어요.'}); // 시안이 실패하면 기다리던 영상도 거둔다
  j = await get(id);
  assert.deepEqual([by(j, 'p3').st, by(j, 'p3').error], ['none', '그림을 못 그렸어요.']);
});

test('단계 영상이 모두 나오면 통과 없이 저절로 이어 붙이고, 다시 만들면 새로 잇는다', async () => {
  const id = await make();
  for (const s of ['p3', 'p4', 'p5', 'p6', 'p7']) await patch(id, {remove: s});
  await written(id);
  for (const s of ['p1', 'p2']) await board(id, s);
  await clip(id, 'p1');
  assert.equal((await get(id)).tasks.final, null);
  await clip(id, 'p2');
  let t = await next();
  assert.equal(t.task, 'final');
  await clip(id, 'p1'); // 잇는 동안 한 단계를 다시 만들었다
  await film(t);
  await report(t, {result: {seconds: 20}});
  let j = await get(id);
  assert.deepEqual([j.final.dirty, j.tasks.final.state], [true, 'wait']);
  t = await next();
  await film(t);
  await report(t, {result: {seconds: 20}});
  j = await get(id);
  assert.deepEqual([j.final.dirty, j.tasks.final, j.stages.map((s) => s.st).join()], [false, null, 'clip,clip']);
  await ask(id, {task: 'clip', stage: 'p2'});
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'upload', yt: {}})).status, 400); // 만드는 중에는 안 올린다
  assert.equal((await get(id)).youtube, null);
});

test('날짜와 시간을 정하면 그때 나간다. 지난 시간과 30일 넘는 때는 안 받는다', async () => {
  const id = await make();
  await patch(id, {stage: 'p1', set: {say: '글'}});
  mock.timers.enable({apis: ['Date'], now: Date.parse('2026-12-31T14:00:00Z')});
  try {
    const at = (when, o = {task: 'board', stage: 'p1'}) => call('POST', `/jobs/${id}/tasks`, {...o, when});
    for (const bad of ['2026-12-31T13:59:00Z', '2027-02-01T00:00:00Z', '아무때나', 5]) assert.equal((await at(bad)).status, 400);
    assert.equal((await at('2027-01-02T14:00:00+09:00', {task: 'script'})).status, 400);
    assert.equal(by((await at('2027-01-02T14:00:00+09:00')).body, 'p1').later, '2027-01-02T05:00:00.000Z');
    assert.equal((await ok('GET', '/jobs')).jobs[0].text, '정한 시간에 만들어요');
    mock.timers.setTime(Date.parse('2027-01-02T04:59:00Z'));
    assert.equal((await next()).job, null);
    mock.timers.setTime(Date.parse('2027-01-02T05:00:01Z'));
    assert.equal((await next()).task, 'board');
  } finally { mock.timers.reset(); }
});

test('영상은 방송국만 올리고, 암호 연 기기만 본다. 다시 만들면 앞의 것은 지운다', async () => {
  const id = await make(), r2 = env.DOCU_VIDEO;
  await written(id);
  await board(id, 'p1');
  await ask(id, {task: 'clip', stage: 'p1'});
  let t = await next();
  assert.equal((await film(t, MP4, {authorization: ''})).status, 401);
  assert.equal((await film({...t, stage: 'p2'})).status, 400); // 만드는 중인 단계가 아니다
  assert.equal((await film({...t, rev: 99})).status, 409);
  assert.equal((await film(t, MP4, {'content-type': 'text/html'})).status, 400);
  assert.equal((await film(t, MP4, {'content-length': ''})).status, 400);
  assert.equal((await film(t, MP4, {'content-length': String(96 * 1024 * 1024)})).status, 400);
  assert.equal(r2._m.size, 0);
  env.DOCU_VIDEO = undefined;
  assert.equal((await film(t)).status, 503);
  env.DOCU_VIDEO = r2;
  await film(t);
  await report(t, {result: {seconds: 7}});
  const url = by(await get(id), 'p1').clip.preview;
  assert.equal((await watch(url, {})).status, 401);
  let r = await watch(url, {cookie});
  assert.deepEqual([r.status, r.headers.get('content-type'), r.headers.get('content-length'), r.headers.get('accept-ranges')], [200, 'video/mp4', '10', 'bytes']);
  for (const [range, want, len] of [['bytes=0-1', 'bytes 0-1/10', 2], ['bytes=4-', 'bytes 4-9/10', 6], ['bytes=-3', 'bytes 7-9/10', 3]]) {
    r = await watch(url, {cookie, range});
    assert.deepEqual([r.status, r.headers.get('content-range'), (await r.arrayBuffer()).byteLength], [206, want, len]);
  }
  assert.equal((await watch(url, {cookie, range: 'bytes=50-'})).status, 416);
  await clip(id, 'p1');
  const now = by(await get(id), 'p1').clip.preview;
  assert.notEqual(now, url);
  assert.equal((await watch(url, {cookie})).status, 404);
  assert.equal((await watch(now, {cookie})).status, 200);
  await patch(id, {remove: 'p1'});
  assert.equal(r2._m.size, 0);
});

test('영상에 실제로 쓴 것(used)이 설정과 다르면 무엇이 다른지 알리고, 전체 영상 만들기에 다시 넣는다', async () => {
  const id = await make(); await written(id);
  await patch(id, {stage: 'p1', set: {anchor: true}});
  await board(id, 'p1');
  const shot = async (used) => {
    await ask(id, {task: 'clip', stage: 'p1'});
    const t = await next();
    await film(t);
    return [t, await report(t, {result: {seconds: 7, ...(used && {used})}})];
  };
  const one = async () => by(await get(id), 'p1');
  await shot();
  let s = await one();
  assert.deepEqual([s.diff, s.checked], [[], false]); // 기록이 없으면 확인 못 함
  const [t, r] = await shot({anchor: false, bg: 'bg05', say: 'p1 대본.', pics_seen: []});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  s = await one();
  assert.deepEqual([s.diff, s.checked, s.dirty, s.st], [[{k: 'anchor', now: true, made: false}], true, false, 'clip']);
  assert.deepEqual(s.clip, {preview: `/api/docu/jobs/${id}/clips/p1?rev=${t.rev}`, seconds: 7});
  // 만든 뒤에 고친 것도 같은 표에 나온다. 부호만 다른 대본은 같은 말이다
  await patch(id, {stage: 'p1', set: {anchor: false, direction: '크게'}});
  assert.deepEqual((await one()).diff, [{k: 'direction'}]);
  await patch(id, {stage: 'p1', set: {anchor: true, direction: ''}});
  await ask(id, {task: 'clip'});
  assert.equal(by(await get(id), 'p1').st, 'mclip');
  const n = await next({tasks: ['clip']});
  assert.equal((await report(n, {result: {seconds: 7, used: {anchor: '예'}}})).status, 400);
  await film(n);
  assert.equal((await report(n, {result: {seconds: 7, used: {anchor: true}}})).status, 200);
  assert.deepEqual((await one()).diff, []);
});

test('영상을 만들며 장면을 다시 짜면 그 단계의 시안 그림도 바꾼다', async () => {
  const id = await make(); await written(id); await board(id, 'p1');
  const old = by(await get(id), 'p1').board;
  await ask(id, {task: 'clip', stage: 'p1'});
  const t = await next(), pic = new Uint8Array([...PNG, 9]);
  assert.equal((await call('PUT', `/jobs/${id}/pics/p2?rev=${t.rev}`, pic, PC)).status, 400);
  await ok('PUT', `/jobs/${id}/pics/p1?rev=${t.rev}`, pic, PC);
  await film(t); await report(t, {result: {seconds: 7}});
  assert.notEqual(by(await get(id), 'p1').board, old);
});

test('유튜브에 올릴 글: 첫 완성본이 나오면 AI가 쓰고, 직접 고치면 멈추고, 쓰기 전으로 돌린다', async () => {
  const id = await make();
  for (const p of ['p3', 'p4', 'p5', 'p6', 'p7']) await patch(id, {remove: p});
  await written(id);
  for (const p of ['p1', 'p2']) { await board(id, p); await clip(id, p); }
  let t = await next(); await film(t); await report(t, {result: {seconds: 20}});
  let j = await get(id);
  assert.equal(j.tasks.meta.state, 'wait');
  assert.deepEqual([j.yt.title, j.yt.desc], ['OpenSpec', '자료\n공식: https://openspec.dev/']);
  assert.match((await ok('GET', '/jobs')).jobs[0].text, /완성본을 봐/); // 글 쓰기는 기다리게 하지 않는다
  assert.equal((await next()).job, null); // meta를 모르는 방송국에는 안 나간다
  t = await next({tasks: ['meta']});
  assert.deepEqual([t.task, t.sources.length, t.recipe.stages[0].seconds], ['meta', 1, 7]);
  await patch(id, {yt: {title: '내 제목'}});
  const wrote = {title: 'AI 제목', desc: 'AI 설명', comment: 'AI 댓글', cards: [{at: 3, text: '재생목록'}]};
  assert.equal((await report(t, {result: wrote})).status, 409);
  await ask(id, {task: 'meta'});
  t = await next({tasks: ['meta']});
  await patch(id, {yt: {visibility: 'public'}}); // 공개 범위는 쓰기를 멈추지 않는다
  assert.equal((await report(t, {result: wrote})).status, 200);
  j = await get(id);
  assert.deepEqual([j.yt.title, j.yt.visibility, j.yt.old, j.tasks.meta], ['AI 제목', 'public', true, null]);
  await patch(id, {undoYt: true});
  j = await get(id);
  assert.deepEqual([j.yt.title, j.yt.old], ['내 제목', false]);
  assert.equal((await call('PATCH', '/jobs/' + id, {yt: {title: 5}})).status, 400);
});

test('AI에게 묻기: 묻고, 답의 바꿀 것에서 고른 단계만 바꿔 다시 만든다', async () => {
  const id = await make(); await written(id);
  for (const p of ['p1', 'p2']) { await board(id, p); await clip(id, p); }
  const chat = {tasks: ['chat']}, q = '기술 이야기는 빼고 말을 조금 빠르게';
  assert.equal((await get(id)).chatter, false);
  await next(chat);
  assert.equal((await get(id)).chatter, true);
  await ask(id, {task: 'chat', text: q});
  let j = await get(id);
  assert.deepEqual([j.talk[''][0].text, j.chats[''].state, by(j, 'p1').st], [q, 'wait', 'clip']);
  assert.match((await ok('GET', '/jobs')).jobs[0].text, /영상 2개를 봐/); // 묻는 것은 만드는 일이 아니다
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'chat', text: '또'})).status, 409); // 답을 기다리는 중
  assert.equal((await next()).job, null); // chat을 모르는 방송국에는 안 나간다
  await ok('POST', `/jobs/${id}/stop`, {}); // 그만 만들기는 대화를 지우지 않는다
  const t = await next(chat);
  assert.deepEqual([t.task, t.stage, t.talk.at(-1).text], ['chat', null, q]);
  assert.equal((await report(t, {partial: '쓰는'})).status, 200);
  assert.equal((await get(id)).chats[''].live, '쓰는');
  const plan = [{stage: 'p1', items: ['말을 조금 빠르게'], redo: 'clip', set: {direction: '말을 조금 빠르게'}}, {stage: 'p2', items: ['새 대본'], redo: 'board', set: {say: '새 대본', anchor: false}}];
  for (const bad of [[{...plan[0], stage: 'p99'}], [plan[0], plan[0]], [{...plan[0], redo: 'final'}], [{...plan[0], set: {name: 'x'}}], [{...plan[0], items: []}]])
    assert.equal((await report(t, {result: {text: '답', plan: bad}})).status, 400);
  assert.equal((await report(t, {result: {text: '이렇게 바꿀게요', plan}})).status, 200);
  j = await get(id);
  const a = j.talk[''].at(-1);
  assert.deepEqual([a.who, a.done, j.chats[''], by(j, 'p1').direction], ['ai', false, undefined, '']); // 누르기 전에는 그대로
  const go = (stages) => call('POST', `/jobs/${id}/apply`, {talk: a.id, stages});
  assert.equal((await go([])).status, 400);
  assert.equal((await go(['p2', 'p3'])).status, 400);
  await patch(id, {stage: 'p2', set: {say: '그 사이 고침'}});
  assert.equal((await go(['p1', 'p2'])).status, 409); // 답이 나온 뒤 고친 것은 덮지 않는다
  assert.equal(by(await get(id), 'p1').direction, '');
  assert.equal((await go(['p1'])).status, 200);
  assert.equal((await go(['p1'])).status, 409); // 두 번 누르기
  j = await get(id);
  assert.deepEqual([by(j, 'p1').direction, by(j, 'p1').st, by(j, 'p2').say, j.talk[''].at(-1).done], ['말을 조금 빠르게', 'mclip', '그 사이 고침', true]);
  const c = await next();
  assert.deepEqual([c.task, c.stage, c.fix], ['clip', 'p1', ['말을 조금 빠르게']]);
  await film(c); await report(c, {result: {seconds: 6, did: '말을 1.1배로 했어요'}});
  assert.equal((await get(id)).talk[''].at(-1).text, '1. 문제: 말을 1.1배로 했어요');
});

test('단계에서 물으면 그 단계만 바꾸고, 대본이 바뀌면 시안부터 다시 만든다. 캡처를 붙일 수 있다', async () => {
  const id = await make(); await written(id); await board(id, 'p2'); await clip(id, 'p2'); await next({tasks: ['chat']});
  const {pic} = await ok('POST', `/jobs/${id}/refs?talk=1`, PNG);
  assert.equal((await call('POST', `/jobs/${id}/tasks`, {task: 'chat', stage: 'p2', text: 'x', pic: 'board-p2'})).status, 400);
  await ask(id, {task: 'chat', stage: 'p2', text: '여기 왜 이래?', pic});
  let t = await next({tasks: ['chat']});
  assert.match(t.talk[0].pic, new RegExp('^https://.*/pics/' + pic));
  assert.equal((await report(t, {error: 'AI가 멈췄어요'})).status, 200);
  assert.equal((await get(id)).chats.p2.error, 'AI가 멈췄어요');
  await ask(id, {task: 'chat', stage: 'p2'}); // 같은 말을 다시 보낸다
  assert.equal((await get(id)).talk.p2.length, 1);
  t = await next({tasks: ['chat']});
  const line = {stage: 'p2', items: ['짧게'], redo: 'board', set: {say: '짧은 대본'}};
  assert.equal((await report(t, {result: {text: '답', plan: [{...line, stage: 'p1'}]}})).status, 400);
  await report(t, {result: {text: '답', plan: [line]}});
  await ok('POST', `/jobs/${id}/apply`, {talk: (await get(id)).talk.p2.at(-1).id, stages: ['p2']});
  let s = by(await get(id), 'p2');
  assert.deepEqual([s.say, s.st, s.then, s.old.say], ['짧은 대본', 'mboard', true, 'p2 대본']);
  t = await next();
  assert.deepEqual([t.task, t.fix], ['board', ['짧게']]);
  await ok('PUT', `/jobs/${id}/pics/p2?rev=${t.rev}`, PNG, PC); await report(t, {result: {}});
  assert.equal((await next()).task, 'clip');
  await ask(id, {task: 'chat', stage: 'p1', text: '하나'}); await ask(id, {task: 'chat', text: '둘'});
  await ok('POST', `/jobs/${id}/stop`, {task: 'chat', stage: 'p1'});
  assert.deepEqual(Object.keys((await get(id)).chats), ['']);
  await patch(id, {remove: 'p2'});
  assert.equal((await get(id)).talk.p2, undefined);
});

test('전체 지시로 단계를 빼면 남은 단계를 다시 잇는다', async () => {
  const id = await make();
  for (const p of ['p3', 'p4', 'p5', 'p6', 'p7']) await patch(id, {remove: p});
  await written(id);
  for (const p of ['p1', 'p2']) { await board(id, p); await clip(id, p); }
  let t = await next(); await film(t); await report(t, {result: {seconds: 14}});
  await ask(id, {task: 'chat', text: '이유 단계는 빼 줘'});
  t = await next({tasks: ['chat']});
  await report(t, {result: {text: '뺄게요', plan: [{stage: 'p1', items: ['빼기'], redo: 'remove'}, {stage: 'p2', items: ['빼기'], redo: 'remove'}]}});
  const talk = (await get(id)).talk[''].at(-1).id;
  assert.equal((await call('POST', `/jobs/${id}/apply`, {talk, stages: ['p1', 'p2']})).status, 400);
  await ok('POST', `/jobs/${id}/apply`, {talk, stages: ['p2']});
  const j = await get(id);
  assert.deepEqual([j.stages.map((s) => s.id), j.tasks.final.state], [['p1'], 'wait']);
});

test('말 빠르기는 단계마다 정하고, 바꾸면 영상만 다시 만든다. 1배는 전에 만든 영상과 같다', async () => {
  const id = await make(); await written(id); await board(id, 'p1'); await clip(id, 'p1');
  const one = async () => by(await get(id), 'p1');
  assert.deepEqual([(await one()).speed, (await one()).dirty], [1, false]);
  for (const speed of [2, '1.1', null]) assert.equal((await call('PATCH', '/jobs/' + id, {stage: 'p1', set: {speed}})).status, 400);
  await patch(id, {stage: 'p1', set: {speed: 1.1}});
  assert.deepEqual([(await one()).dirty, (await one()).diff], [true, [{k: 'speed', now: 1.1, made: 1}]]);
  await ask(id, {task: 'clip', stage: 'p1'});
  const t = await next(); await film(t);
  assert.equal(t.recipe.stages[0].speed, 1.1);
  await report(t, {result: {seconds: 6, used: {speed: 1.1}}});
  assert.deepEqual([(await one()).dirty, (await one()).diff], [false, []]);
});

test('단계 제목 화면 빼기: 전체 지시나 체크로 바꾸면 단계는 두고 완성본만 다시 잇는다', async () => {
  const id = await make();
  for (const p of ['p3', 'p4', 'p5', 'p6', 'p7']) await patch(id, {remove: p});
  await written(id);
  for (const p of ['p1', 'p2']) { await board(id, p); await clip(id, p); }
  const join = async () => { const t = await next(); assert.equal(t.task, 'final'); await film(t); await report(t, {result: {seconds: 14}}); return t; };
  assert.equal((await join()).recipe.hide_cards, false);
  const line = {stage: null, items: ['단계 제목 화면 빼기'], redo: 'final', set: {hide_cards: true}}, chat = {tasks: ['chat']};
  await ask(id, {task: 'chat', stage: 'p1', text: '빼'});
  let t = await next(chat);
  assert.equal((await report(t, {result: {text: '답', plan: [line]}})).status, 400); // 단계 대화에서는 안 된다
  await report(t, {error: '못 함'});
  await ask(id, {task: 'chat', text: '제목 화면 빼 줘'});
  t = await next(chat);
  for (const bad of [{...line, redo: 'clip'}, {...line, set: {say: 'x'}}, {...line, set: {hide_cards: 1}}]) assert.equal((await report(t, {result: {text: '답', plan: [bad]}})).status, 400);
  await report(t, {result: {text: '답', plan: [line, {stage: 'p1', items: ['빠르게'], redo: 'clip', set: {speed: 1.1}}]}});
  await ok('POST', `/jobs/${id}/apply`, {talk: (await get(id)).talk[''].at(-1).id, stages: [null, 'p1']});
  let j = await get(id);
  assert.deepEqual([j.hide_cards, j.tasks.final, by(j, 'p1').st, by(j, 'p2').st], [true, null, 'mclip', 'clip']);
  t = await next(); await film(t); await report(t, {result: {seconds: 6}});
  assert.equal((await join()).recipe.hide_cards, true); // 단계까지 나온 뒤 한 번만 잇는다
  assert.equal((await next()).job, null);
  assert.equal((await get(id)).final.dirty, false);
  await patch(id, {hide_cards: false});
  j = await get(id);
  assert.deepEqual([j.final.dirty, j.tasks.final], [true, null]); // 체크만으로는 만들지 않는다
  assert.equal((await call('PATCH', '/jobs/' + id, {hide_cards: 'x'})).status, 400);
});

test('말 빠르기: 조금 다르거나 한계까지 늦춘 것은 맞는 것으로 본다', async () => {
  const id = await make(); await written(id); await board(id, 'p1');
  for (const [want, got, off] of [[1.1, 1.09, 0], [1.1, 1, 1], [0.8, 0.9, 0], [0.9, 1, 1], [0.9, 0.8, 1]]) {
    await patch(id, {stage: 'p1', set: {speed: want}});
    await ask(id, {task: 'clip', stage: 'p1'});
    const t = await next(); await film(t); await report(t, {result: {seconds: 6, used: {speed: got}}});
    assert.equal(by(await get(id), 'p1').diff.length, off, `${want} ${got}`);
  }
});
