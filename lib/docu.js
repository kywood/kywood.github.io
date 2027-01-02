/* 보도국 "다큐제작실" (D1 표 docu_job, docu_task, docu_out, docu_pic, docu_conf, docu_talk)
 * - 방송 하나(job) = 주제 + 단계들(doc.stages). 단계는 사이트가 원본이고 wood가 고친다.
 * - 버튼을 누르면 할 일(docu_task)이 쌓이고, 방송국 PC가 POST /next 로 연결해 기다리다가 하나씩 받아 가서 report 로 돌려준다.
 *   끝난 할 일은 지운다. 그래서 rev 가 표에 없으면 "멈췄거나 이미 끝난 일"(409)이다.
 * - 결과(docu_out)에는 만들 때의 입력(fp)을 같이 적는다. 지금 입력과 다르면 다시 만들어야 하는 것(dirty)이다.
 * - 공개로 읽히는 것은 없다. 보기·고치기·시키기는 기기 암호, 받아 가기·돌려주기는 방송국 열쇠. 열쇠로는 승인할 수 없다.
 */
import {json, fail, db, authed, locked} from './server.js';
import {broadcasterOk, sniff, sha, ID as SLUG} from './studio.js';
import {Bad, isObj, str, list, obj} from './topics.js';

export const WAIT = {total: 25e3, step: 1000}; // 할 일이 없을 때 /next 를 붙잡아 두는 시간과 확인 간격
const TAKEN = 60e3, LEASE = 20 * 60e3;         // 받은 뒤 첫 소식까지, 그다음 소식까지. 넘기면 다시 내보낸다
// 아침 방송 뒤: 다음 05:10(KST). 매일 방송은 05:05에 시작하고, 만드는 동안 방송국이 /next 를 부르지 않아서 끝난 뒤에야 받아 간다.
const MORNING = 20 * 36e5 + 10 * 6e4, DAY = 864e5, morning = (now) => Math.floor((now - MORNING) / DAY + 1) * DAY + MORNING;
const later = (t) => t?.state === 'wait' && t.lease > Date.now() ? new Date(t.lease).toISOString() : null; // 기다리는 일의 lease 는 시작할 시각
const idle = (t) => !!t && t.state !== 'fail' && t.lease < Date.now(); // 집 PC가 아직 받아 가지 않았거나 소식이 끊긴 일
const MAX_STAGES = 12, MAX_REFS = 3, MAX_REF = 1024 * 1024, MAX_BOARD = 400 * 1024, MAX_FILM = 95 * 1024 * 1024; // Cloudflare 무료 요금제는 요청 하나에 100MB까지
const TASKS = ['script', 'board', 'clip', 'final', 'upload', 'meta', 'chat']; // meta: 유튜브 제목·더보기·댓글·카드 쓰기, chat: 묻는 말에 답하고 바꿀 것 정리
const ASKED = ['meta', 'chat']; // tasks에 적은 연결에만 준다
const RECIPE = {id: 'explainer', name: '문제 해결형', version: 0, limits: {max_sec: 120}}; // 방송국이 레시피를 보내기 전
const BASE = [['문제', 15, '바이브 코딩을 하는데 문제가 계속 생기는 모습'], ['이유', 8, '왜 자꾸 그런지', true], ['해결책', 7, '그래서 이런 도구가 있다'],
  ['개념', 12, '이 도구가 무엇인지'], ['사용법', 26, '문제 단계의 그 일을 다시 해서 되는 모습까지'], ['장단점', 19, '좋은 점과 아쉬운 점'],
  ['인사', 12, '어디에 쓰면 좋은지 한마디와 인사', true]].map(([name, sec, goal, anchor = false]) => ({name, sec, goal, anchor, bg: 'bg05'}));

class Clash extends Error {}
const gone = () => fail('not_found_error', '없는 방송이에요.', 404);

const ready = new WeakSet();
async function open(env) {
  const d = await db(env);
  if (d && !ready.has(d)) {
    await d.batch([
      'CREATE TABLE IF NOT EXISTS docu_job (id TEXT PRIMARY KEY, topic TEXT NOT NULL, note TEXT NOT NULL, recipe TEXT NOT NULL, doc TEXT NOT NULL, ver INTEGER NOT NULL DEFAULT 1, youtube TEXT, created TEXT NOT NULL, updated TEXT NOT NULL)',
      "CREATE TABLE IF NOT EXISTS docu_task (rev INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT NOT NULL, kind TEXT NOT NULL, stage TEXT NOT NULL DEFAULT '', data TEXT, state TEXT NOT NULL DEFAULT 'wait', lease INTEGER NOT NULL DEFAULT 0, fp TEXT, live TEXT, progress TEXT, error TEXT)",
      'CREATE UNIQUE INDEX IF NOT EXISTS docu_task_one ON docu_task (job, kind, stage)',
      'CREATE TABLE IF NOT EXISTS docu_out (job TEXT NOT NULL, stage TEXT NOT NULL, kind TEXT NOT NULL, rev INTEGER NOT NULL, fp TEXT NOT NULL, body TEXT NOT NULL, ok INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (job, stage, kind))',
      'CREATE TABLE IF NOT EXISTS docu_pic (job TEXT NOT NULL, slot TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, hash TEXT NOT NULL, rev INTEGER, PRIMARY KEY (job, slot))',
      'CREATE TABLE IF NOT EXISTS docu_conf (key TEXT PRIMARY KEY, val TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS docu_talk (id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT NOT NULL, stage TEXT NOT NULL, who TEXT NOT NULL, text TEXT NOT NULL, pic TEXT, plan TEXT, done INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL)'
    ].map((q) => d.prepare(q)));
    ready.add(d);
  }
  return d;
}
const getConf = async (d, k) => { const v = await d.prepare('SELECT val FROM docu_conf WHERE key = ?').bind(k).first('val'); return v ? JSON.parse(v) : null; };
const setConf = (d, k, v) => d.prepare('INSERT INTO docu_conf (key, val) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET val = ?2').bind(k, JSON.stringify(v)).run();

// ---------- 읽기 ----------
// doc.bg = 전체 배경. 단계의 bg가 비어 있으면 그것을 쓴다. 전체 배경이 없던 때의 글은 기본 배경 단계를 "안 고름"으로 읽는다.
function docOf(raw) {
  const doc = JSON.parse(raw);
  if (doc.bg == null) { doc.bg = 'bg05'; for (const s of doc.stages) if (s.bg === doc.bg) s.bg = ''; }
  for (const s of doc.stages) s.speed ??= 1; // 말 빠르기가 없던 때의 방송
  return doc;
}
const rowsOf = async (d, table, cols, id) => (await d.prepare(`SELECT ${cols} FROM ${table} WHERE job = ? ORDER BY rev`).bind(id).all()).results;
async function load(d, id) {
  const row = await d.prepare('SELECT * FROM docu_job WHERE id = ?').bind(id).first();
  if (!row) return null;
  return {...row, doc: docOf(row.doc), outs: await rowsOf(d, 'docu_out', '*', id), tasks: await rowsOf(d, 'docu_task', '*', id)};
}
const picUrl = (id, slot, hash) => `/api/docu/jobs/${id}/pics/${slot}?v=${hash}`;
const inputs = (s, doc) => JSON.stringify([s.say, s.direction, s.bg || doc.bg, s.anchor, s.refs, s.pics, ...(s.speed === 1 ? [] : [s.speed])]); // 빠르기 1은 적지 않는다(전에 만든 것과 그대로 같게)
// 영상에 들어간 것과 지금 설정이 다른 곳. 방송국이 실제로 쓴 것(used)을 알려 준 칸은 그것과, 나머지는 만들 때의 입력(fp)과 견준다.
const KEYS = ['say', 'direction', 'bg', 'anchor', 'refs', 'pics', 'speed']; // inputs의 차례
const plain = (v) => Array.isArray(v) ? [...v].sort().join() : String(v).replace(/[^\p{L}\p{N}]/gu, '');
// 말 빠르기는 조금 다르거나, 집 PC가 한계까지 늦춘 것(고른 값보다 빠르지만 1보다 느림)이면 맞는 것으로 본다.
function diffOf(s, doc, out) {
  const now = JSON.parse(inputs(s, doc)), made = JSON.parse(out.fp), used = JSON.parse(out.body).used ?? {};
  return KEYS.map((k, i) => ({k, now: now[i] ?? 1, made: used[k] ?? made[i] ?? 1}))
    .filter((x) => x.k === 'speed' ? Math.abs(x.now - x.made) > 0.021 && !(used.speed != null && x.now < x.made && x.made < 1) : used[x.k] != null ? plain(x.now) !== plain(x.made) : JSON.stringify(x.now) !== JSON.stringify(x.made))
    .map((x) => ['anchor', 'bg', 'speed'].includes(x.k) ? x : {k: x.k});
}
function usedOf(u) {
  if (u == null) return {};
  obj(u, 'used');
  const o = {};
  for (const k of ['anchor', 'bg', 'say', 'speed']) if (u[k] != null) o[k] = FIELDS[k](u[k]);
  if (u.pics_seen != null) o.pics = list(u.pics_seen, 'pics_seen', MAX_REFS, (x, at) => str(x, at, 500, true).replace(/^.*\/pics\/|\?.*$/g, ''));
  return Object.keys(o).length ? {used: o} : {};
}
const clips = (j) => j.doc.stages.map((s) => s.id + ':' + (j.outs.find((o) => o.kind === 'clip' && o.stage === s.id)?.rev ?? '')).join() + (j.doc.hide_cards ? '|제목 화면 없음' : '');

// 유튜브에 올라갈 글. 고치기 전에는 주제와 확인한 자료로 채워 보인다
const noTag = (max, name) => (v) => { if (/[<>]/.test(text(max, name)(v))) throw new Bad(`${name}: < 와 > 는 유튜브가 받지 않아요.`); return v; };
const YT = {
  title: noTag(100, '제목'), comment: (v) => text(2000, '고정 댓글')(v),
  desc: (v) => { noTag(5000, '더보기')(v); if (new TextEncoder().encode(v).length > 5000) throw new Bad('더보기: 유튜브 한도(5,000바이트, 한글 약 1,600자)를 넘었어요.'); return v; },
  cards: (v) => list(v, '카드', 5, (x, at) => { if (!Number.isInteger(obj(x, at).at) || x.at < 0 || x.at > 600) throw new Bad(`${at} 시각이 틀렸어요.`); return {at: x.at, text: text(100, at)(x.text)}; }),
  visibility: (v) => { if (!['public', 'unlisted'].includes(v)) throw new Bad('공개 범위를 골라 주세요.'); return v; }
};
const ytOf = (j) => ({title: j.topic, desc: j.doc.sources.length ? '자료\n' + j.doc.sources.map((x) => `${x.title}: ${x.url}`).join('\n') : '', comment: '', cards: [], visibility: 'unlisted', ...j.doc.yt});
const can = async (d, k) => Date.now() - await getConf(d, k) < DAY; // uploader·chatter: 집 PC가 하루 안에 올리기·대화를 받겠다고 했다
// 유튜브에 올린 방송은 닫히고, 다시 열어야(doc.open) 고칠 수 있다. 올린 글과 시각은 doc.sent에 남긴다
const openOnly = (j) => { if (j.youtube && !j.doc.open) throw new Clash('유튜브에 올린 방송이에요. "다시 열어서 고치기"를 먼저 눌러 주세요.'); };
const sentOf = (j) => j.doc.sent ?? {at: j.updated, yt: ytOf(j)}; // sent를 적기 전에 올린 방송은 그 뒤로 고친 적이 없다
const done = (s) => (s.st === 'clip' || s.st === 'ok') && !s.dirty; // 지금 내용대로 만든 영상이 있다
// 화면이 쓰는 모양. then: 시안이 나오면 영상도 이어서 만든다. st: none 시작 전, mscript·mboard·mclip 만드는 중, board·clip 봐 주세요, ok 통과
function view(j) {
  const stages = j.doc.stages.map((s) => {
    const out = (k) => j.outs.find((o) => o.kind === k && o.stage === s.id);
    const mine = j.tasks.filter((t) => t.stage === s.id && t.kind !== 'chat' || t.kind === 'script' && !t.stage && JSON.parse(t.data).write.includes(s.id));
    const now = mine.filter((t) => t.state !== 'fail'), busy = TASKS.find((k) => now.some((t) => t.kind === k)), task = now.find((t) => t.kind === busy);
    const b = out('board'), c = out('clip'), last = c || b, film = c && JSON.parse(c.body), dirty = !!last && last.fp !== inputs(s, j.doc);
    return {...s, pics: s.pics.map((p) => ({id: p, url: picUrl(j.id, p, p)})),
      st: busy ? 'm' + busy : c ? (c.ok && !dirty ? 'ok' : 'clip') : b ? 'board' : 'none', dirty, later: later(task), wait: idle(task), then: busy === 'board' && now.some((t) => t.kind === 'clip'),
      board: b ? picUrl(j.id, 'board-' + s.id, JSON.parse(b.body).hash) : null, clip: c ? {preview: film.preview, seconds: film.seconds} : null, diff: last ? diffOf(s, j.doc, last) : [], checked: !!film?.used,
      live: task?.live ? JSON.parse(task.live)[s.id] ?? null : null, progress: task?.progress ? JSON.parse(task.progress) : null,
      error: mine.find((t) => t.state === 'fail' && t.stage)?.error ?? null};
  });
  const whole = (k) => { const t = j.tasks.find((x) => x.kind === k && !x.stage); return t ? {state: t.state, board: t.kind === 'script' ? JSON.parse(t.data).board ?? null : null, later: later(t), wait: idle(t), error: t.error, progress: t.progress ? JSON.parse(t.progress) : null} : null; };
  const f = j.outs.find((o) => o.kind === 'final'), sent = j.outs.find((o) => o.kind === 'upload');
  return {id: j.id, topic: j.topic, note: j.note, bg: j.doc.bg, hide_cards: !!j.doc.hide_cards, created: j.created, updated: j.updated, youtube: j.youtube, open: !!j.doc.open, sent: j.youtube ? {...sentOf(j), changed: !!f && f.rev > (sent?.rev ?? 0)} : null, yt: {...ytOf(j), old: !!j.doc.ytOld, comment_id: sent ? JSON.parse(sent.body).comment_id : null}, sources: j.doc.sources, stages,
    final: f ? {...JSON.parse(f.body), dirty: f.fp !== clips(j) || !stages.every(done)} : null,
    tasks: {script: whole('script'), final: whole('final'), upload: whole('upload'), meta: whole('meta')},
    chats: Object.fromEntries(j.tasks.filter((t) => t.kind === 'chat').map((t) => [t.stage, {state: t.state, wait: idle(t), live: t.live && JSON.parse(t.live), error: t.error}]))};
}
// 나눈 말. 방('')은 방송 전체, 나머지는 단계 하나. 최근 것부터 읽어 차례대로 돌려준다
const talks = async (d, id, stage = null, max = 200) => (await d.prepare('SELECT * FROM docu_talk WHERE job = ?1 AND (?2 IS NULL OR stage = ?2) ORDER BY id DESC LIMIT ?3').bind(id, stage, max).all()).results.reverse()
  .map((t) => ({id: t.id, stage: t.stage, who: t.who, text: t.text, pic: t.pic && picUrl(id, t.pic, t.pic), plan: t.plan ? JSON.parse(t.plan) : [], done: !!t.done, at: t.at}));
const say = (d, id, stage, who, text, {pic = null, plan = null} = {}) => d.prepare('INSERT INTO docu_talk (job, stage, who, text, pic, plan, at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, stage, who, text, pic, plan && JSON.stringify(plan), new Date().toISOString());
async function jobView(d, id) {
  const talk = {};
  for (const t of await talks(d, id)) (talk[t.stage] ||= []).push(t);
  return json({...view(await load(d, id)), talk, pc: await getConf(d, 'pc'), uploader: await can(d, 'uploader'), chatter: await can(d, 'chatter')});
}

async function jobList(d) {
  const jobs = (await d.prepare('SELECT * FROM docu_job ORDER BY updated DESC LIMIT 30').all()).results;
  const all = async (t) => (await d.prepare(`SELECT * FROM ${t} WHERE job IN (SELECT id FROM docu_job ORDER BY updated DESC LIMIT 30)`).all()).results;
  const outs = await all('docu_out'), tasks = await all('docu_task');
  return json({pc: await getConf(d, 'pc'), jobs: jobs.map((row) => {
    const j = {...row, doc: docOf(row.doc), outs: outs.filter((o) => o.job === row.id), tasks: tasks.filter((t) => t.job === row.id)};
    const v = view(j), shut = v.youtube && !v.open, n = (st) => v.stages.filter((s) => s.st === st).length, on = j.tasks.filter((t) => t.state !== 'fail' && !ASKED.includes(t.kind)), making = on.length > 0;
    const see = v.final && !v.final.dirty && !making ? v.open && !v.sent.changed ? '다시 열어서 고치는 중' : '완성본을 봐 주세요' : n('clip') ? `영상 ${n('clip')}개를 봐 주세요` : n('board') ? `시안 ${n('board')}개를 봐 주세요` : '';
    return {id: v.id, topic: v.topic, updated: v.updated, youtube: v.youtube, turn: shut ? 'done' : see || !making ? 'me' : 'pc',
      text: shut ? '유튜브에 올림' : see || (making ? on.every(later) ? on.every((t) => t.lease % DAY === MORNING) ? '아침 방송 뒤에 만들어요' : '정한 시간에 만들어요' : on.every((t) => idle(t) || later(t)) ? '집 PC가 받기를 기다리는 중' : '집 PC가 만드는 중' : v.stages.every(done) ? '이어 붙일 차례' : v.stages.some((s) => s.say) ? '시안을 만들 차례' : '대본을 정할 차례')};
  })});
}

// ---------- 고치기 ----------
// 화면과 방송국이 같은 방송을 동시에 고쳐도 서로 덮지 않게, 읽은 판(ver)이 그대로일 때만 쓴다.
async function edit(d, id, fn, also = () => [], closed = false) { // closed: 닫힌 방송도 고친다
  for (let i = 0; i < 6; i++) {
    const j = await load(d, id);
    if (!closed) openOnly(j);
    fn(j.doc, j);
    const now = new Date().toISOString();
    const done = await d.prepare('UPDATE docu_job SET doc = ?, ver = ver + 1, updated = ? WHERE id = ? AND ver = ?').bind(JSON.stringify(j.doc), now, id, j.ver).run();
    if (done.meta.changes) { const more = also(j); if (more.length) await d.batch(more); return; }
  }
  throw new Clash('다른 곳에서 고치는 중이에요. 다시 해 주세요.');
}
const stageOf = (doc, id) => { const s = doc.stages.find((x) => x.id === id); if (!s) throw new Bad('없는 단계예요.'); return s; };
const text = (max, name) => (v) => { if (typeof v !== 'string' || v.length > max) throw new Bad(`${name}: ${max}자 이하 글자여야 해요.`); return v; };
const FIELDS = {
  name: text(10, '단계 이름'), goal: text(200, '단계 내용'), say: text(1500, '대본'), direction: text(1000, '영상 지침'), refs: text(2000, '참고 자료'),
  sec: (v) => { if (!Number.isInteger(v) || v < 1 || v > 120) throw new Bad('초는 1~120이어야 해요.'); return v; },
  speed: (v) => { if (!(typeof v === 'number' && v >= 0.8 && v <= 1.3)) throw new Bad('말 빠르기는 0.8~1.3배여야 해요.'); return v; },
  anchor: (v) => { if (typeof v !== 'boolean') throw new Bad('앵커는 켜거나 꺼야 해요.'); return v; },
  bg: (v) => { if (typeof v !== 'string' || v && !SLUG.test(v)) throw new Bad('배경 이름이 틀렸어요.'); return v; }
};
const onOff = (v) => { if (typeof v !== 'boolean') throw new Bad('제목 화면은 넣거나 빼야 해요.'); return v; };
const blank = (id, s) => ({id, name: '', goal: '', sec: 10, anchor: false, bg: '', say: '', speed: 1, mine: false, old: null, direction: '', refs: '', pics: [], ...s});
const newDoc = ({bg, hide_cards = false, stages}) => ({seq: stages.length, bg, hide_cards, sources: [], stages: stages.map((s, i) => blank('p' + (i + 1), s))});

async function patch(d, id, b) {
  obj(b, '요청');
  const drop = (sql, ...a) => d.prepare(sql).bind(id, ...a);
  if (b.stage != null && isObj(b.set)) return edit(d, id, (doc) => {
    const s = stageOf(doc, b.stage);
    for (const [k, v] of Object.entries(b.set)) {
      if (!Object.hasOwn(FIELDS, k)) throw new Bad(`${k}: 고칠 수 없는 칸이에요.`);
      s[k] = FIELDS[k](v);
      if (k === 'say') { s.mine = !!v.trim(); s.old = null; }
    }
  });
  if (b.note != null) {
    const note = text(1000, '전체 지침')(b.note);
    return edit(d, id, () => {}, () => [d.prepare('UPDATE docu_job SET note = ? WHERE id = ?').bind(note, id)]);
  }
  // 직접 고치면 AI가 쓰던 것은 멈춘다
  if (b.yt != null) return edit(d, id, (doc) => {
    for (const [k, v] of Object.entries(obj(b.yt, '유튜브'))) {
      if (!Object.hasOwn(YT, k)) throw new Bad(`${k}: 고칠 수 없는 칸이에요.`);
      doc.yt = {...doc.yt, [k]: YT[k](v)};
    }
  }, () => Object.keys(b.yt).some((k) => k !== 'visibility') ? [drop("DELETE FROM docu_task WHERE job = ? AND kind = 'meta'")] : []);
  if (typeof b.reopen === 'boolean') return edit(d, id, (doc, j) => {
    if (!j.youtube) throw new Bad('아직 유튜브에 올리지 않은 방송이에요.');
    if (!b.reopen && j.tasks.some((t) => t.state !== 'fail')) throw new Clash('만드는 중인 일이 있어요. 끝나거나 멈춘 뒤에 닫아 주세요.');
    doc.sent = sentOf(j); doc.open = b.reopen;
  }, undefined, true);
  if (b.undoYt === true) return edit(d, id, (doc) => { if (doc.ytOld) { doc.yt = doc.ytOld; doc.ytOld = null; } });
  if (b.bg != null) {
    if (!b.bg) throw new Bad('전체 배경을 골라 주세요.');
    return edit(d, id, (doc) => { doc.bg = FIELDS.bg(b.bg); });
  }
  if (b.hide_cards != null) { const v = onOff(b.hide_cards); return edit(d, id, (doc) => { doc.hide_cards = v; }); }
  if (b.undo === true) return edit(d, id, (doc) => {
    for (const s of b.stage != null ? [stageOf(doc, b.stage)] : doc.stages) if (s.old) { s.say = s.old.say; s.mine = s.old.mine; s.old = null; }
  });
  if (b.stage != null && b.ok === true) {
    const s = view(await load(d, id)).stages.find((x) => x.id === b.stage);
    if (!s || !s.clip || s.dirty || s.st[0] === 'm') throw new Bad('통과시킬 영상이 없어요.');
    return edit(d, id, () => {}, () => [drop("UPDATE docu_out SET ok = 1 WHERE job = ? AND kind = 'clip' AND stage = ?", b.stage)]);
  }
  if (b.stage != null && b.unpic != null) return edit(d, id, (doc) => {
    const s = stageOf(doc, b.stage);
    if (!s.pics.includes(b.unpic)) throw new Bad('없는 그림이에요.');
    s.pics = s.pics.filter((p) => p !== b.unpic);
  }, () => [drop('DELETE FROM docu_pic WHERE job = ? AND slot = ?', b.unpic)]);
  if (b.add === true) return edit(d, id, (doc) => {
    if (doc.stages.length >= MAX_STAGES) throw new Bad(`단계는 ${MAX_STAGES}개까지예요.`);
    doc.stages.splice(-1, 0, blank('p' + ++doc.seq)); // 인사 앞에
  });
  if (b.remove != null) {
    let pics;
    return edit(d, id, (doc) => {
      pics = stageOf(doc, b.remove).pics;
      if (doc.stages.length < 2) throw new Bad('단계는 하나 이상 있어야 해요.');
      doc.stages = doc.stages.filter((s) => s.id !== b.remove);
    }, () => [drop('DELETE FROM docu_task WHERE job = ? AND stage = ?', b.remove), drop('DELETE FROM docu_out WHERE job = ? AND stage = ?', b.remove), drop('DELETE FROM docu_talk WHERE job = ? AND stage = ?', b.remove),
      ...['board-' + b.remove, ...pics].map((p) => drop('DELETE FROM docu_pic WHERE job = ? AND slot = ?', p))]);
  }
  if (Array.isArray(b.order)) return edit(d, id, (doc) => {
    if (b.order.length !== doc.stages.length || new Set(b.order).size !== b.order.length) throw new Bad('순서에는 모든 단계가 한 번씩 있어야 해요.');
    doc.stages = b.order.map((x) => stageOf(doc, x));
  });
  throw new Bad('무엇을 고칠지 알 수 없어요.');
}

// ---------- 시키기 ----------
// 지금 이 일을 해도 되나. 안 되면 이유. 누를 때와 내보낼 때 둘 다 본다(그 사이 고칠 수 있어서).
function why(v, kind, s) {
  if ((kind === 'board' || kind === 'clip') && !s) return '없는 단계예요.';
  if (kind === 'board') return s.say.trim() ? null : '대본이 있어야 시안을 만들 수 있어요.';
  if (kind === 'clip') return !s.say.trim() ? '대본이 있어야 영상을 만들 수 있어요.' : s.board ? null : '시안을 먼저 만들어 주세요.';
  if (kind === 'final') return v.stages.every(done) ? null : '모든 단계의 영상이 나와야 이어 붙일 수 있어요.';
  if (kind === 'meta') return v.stages.some((s) => s.say.trim()) ? null : '대본이 있어야 쓸 수 있어요.';
  if (kind === 'upload') return !v.final || v.final.dirty ? '완성본을 먼저 만들어 주세요.' : v.sent && !v.sent.changed ? '올린 영상과 같아요. 영상을 고친 뒤에 올릴 수 있어요.' : null;
  return null;
}
// 실패한 같은 일은 지우고 새로 넣는다. 이미 있는 일은 표의 유일 조건이 막는다(두 번 눌러도 하나).
const put = (d, id, kind, s, data, from) => [
  d.prepare("DELETE FROM docu_task WHERE job = ? AND kind = ? AND stage = ? AND state = 'fail'").bind(id, kind, s ?? ''),
  d.prepare('INSERT OR IGNORE INTO docu_task (job, kind, stage, data, lease) VALUES (?, ?, ?, ?, ?)').bind(id, kind, s ?? '', data && JSON.stringify(data), from)
];
function startAt(when) {
  const from = when === 'now' ? 0 : when === 'morning' ? morning(Date.now()) : typeof when === 'string' ? Date.parse(when) : NaN;
  if (when !== 'now' && !(from > Date.now() && from <= Date.now() + 30 * DAY)) throw new Bad('제작 시간은 지금부터 30일 안으로 정해 주세요.');
  return from;
}
async function addTasks(d, id, b) {
  obj(b, '요청');
  const {task: kind, stage = null, when = 'now', board = false} = b, j = await load(d, id), v = view(j);
  if (!TASKS.includes(kind)) throw new Bad('모르는 일이에요.');
  if (kind === 'chat') return question(d, id, b, j);
  if (when !== 'now' && !(['board', 'clip', 'final'].includes(kind) || kind === 'script' && board === true)) throw new Bad('제작 시간을 고를 수 없는 일이에요.');
  const from = startAt(when);
  openOnly(j);
  if (stage != null) stageOf(j.doc, stage);
  if (board !== false && !(board === true && kind === 'script' && stage == null)) throw new Bad('시안까지 이어 만드는 것은 전체 대본만 돼요.');
  let jobs, first = []; // [단계, 딸린 것], 먼저 넣을 시안
  if (kind === 'script') {
    const write = stage ? [stage] : v.stages.filter((s) => !(s.say.trim() && (s.mine || board))).map((s) => s.id);
    if (!write.length) throw new Bad('모든 단계를 직접 쓰셨어요. 다시 쓸 단계에서 "AI로 다시 쓰기"를 눌러 주세요.');
    if (v.stages.some((s) => s.st === 'mscript' && write.includes(s.id))) throw new Clash('이미 대본을 쓰고 있어요.');
    jobs = [[stage, {write, ...(board && {board: from})}]]; // board: 대본이 끝난 뒤 시안을 시작할 시각
  } else if (kind === 'board' || kind === 'clip') {
    const soon = (s) => kind === 'clip' && !stage && s.say.trim() && (s.st === 'none' || s.st === 'mboard' && !s.then); // 시안부터 나와야 하는 단계
    const pick = stage ? v.stages.filter((s) => s.id === stage) : v.stages.filter((s) => soon(s) || (kind === 'board' ? s.st === 'none' || s.st === 'board' && s.dirty : s.st === 'board' || s.st === 'clip' && (s.dirty || s.diff.length)) && !why(v, kind, s));
    if (!pick.length) throw new Bad('만들 단계가 없어요.');
    for (const s of pick.filter((x) => !soon(x))) {
      if (s.st[0] === 'm') throw new Clash('이미 만들고 있어요.');
      const no = why(v, kind, s); if (no) throw new Bad(no);
    }
    jobs = pick.map((s) => [s.id, null]);
    first = pick.filter((s) => soon(s) && s.st === 'none').flatMap((s) => put(d, id, 'board', s.id, null, from));
  } else {
    const no = why(v, kind); if (no) throw new Bad(no);
    let data = null;
    if (kind === 'upload') { // 화면에 보이던 글을 그대로 맡긴다
      if (!(await can(d, 'uploader'))) throw new Bad('집 PC의 올리기 기능이 아직 꺼져 있어요.');
      data = Object.fromEntries(Object.keys(YT).map((k) => [k, YT[k](obj(b.yt, '유튜브')[k])]));
      if (!data.title.trim()) throw new Bad('제목을 적어 주세요.');
    }
    jobs = [[null, data]];
  }
  await d.batch(first.concat(jobs.flatMap(([s, data]) => put(d, id, kind, s, data, kind === 'script' ? 0 : from)), d.prepare('UPDATE docu_job SET updated = ? WHERE id = ?').bind(new Date().toISOString(), id)));
}

// ---------- AI에게 묻기 ----------
// 말을 적고 답을 시킨다. text가 없으면 답을 못 받은 마지막 말을 다시 보낸다.
async function question(d, id, {stage = null, text: q = null, pic = null}, j) {
  openOnly(j);
  if (stage != null) stageOf(j.doc, stage);
  const room = stage ?? '';
  if (j.tasks.some((t) => t.kind === 'chat' && t.stage === room && t.state !== 'fail')) throw new Clash('AI가 아직 답하고 있어요. 답이 나온 뒤에 보내 주세요.');
  if (q == null && (await talks(d, id, room, 1))[0]?.who !== 'me') throw new Bad('물어볼 말을 적어 주세요.');
  if (pic != null && !(/^q[0-9a-f]{8}$/.test(pic) && await d.prepare('SELECT 1 AS x FROM docu_pic WHERE job = ? AND slot = ?').bind(id, pic).first())) throw new Bad('없는 그림이에요.');
  await d.batch([...(q == null ? [] : [say(d, id, room, 'me', str(q, '물어볼 말', 1000, true), {pic})]), ...put(d, id, 'chat', room, null, 0)]);
}
// 바꿀 것: 단계마다 한 줄. pick이 false면 그대로 두기를 권하는 줄이라 체크를 빼고 보인다. set은 그 단계의 새 설정, redo는 어디부터 다시 만드나. was는 답할 때의 설정(그 뒤에 고친 것을 덮지 않으려고)
const SET = ['say', 'direction', 'bg', 'anchor', 'refs', 'sec', 'speed'];
function planOf(raw, doc, room) {
  const plan = list(raw ?? [], 'plan', MAX_STAGES + 1, (x, at) => {
    const whole = obj(x, at).stage === null, s = whole ? null : stageOf(doc, x.stage), set = obj(x.set ?? {}, at + ' set');
    if (room && s?.id !== room) throw new Bad(`${at}: 이 대화의 단계만 바꿀 수 있어요.`);
    const items = list(x.items, at + ' items', 6, (v, w) => str(v, w, 200, true));
    if (!items.length) throw new Bad(`${at} items: 바꿀 것을 적어야 해요.`);
    if (whole) { // 방송 전체 줄: 지금은 단계 사이 제목 화면뿐
      if (x.redo !== 'final' || Object.keys(set).join() !== 'hide_cards') throw new Bad(`${at}: 전체 줄은 redo가 final이고 set에는 hide_cards만 있어야 해요.`);
      return {stage: null, items, redo: 'final', pick: x.pick !== false, set: {hide_cards: onOff(set.hide_cards)}, was: {hide_cards: !!doc.hide_cards}};
    }
    if (!['clip', 'board', 'remove'].includes(x.redo)) throw new Bad(`${at} redo는 clip, board, remove 가운데 하나여야 해요.`);
    for (const [k, v] of Object.entries(set)) { if (!SET.includes(k)) throw new Bad(`${at} set ${k}: 바꿀 수 없는 칸이에요.`); FIELDS[k](v); }
    if ('say' in set && !set.say.trim()) throw new Bad(`${at} set say: 대본은 비울 수 없어요.`);
    return {stage: s.id, items, redo: x.redo, pick: x.pick !== false, set, was: Object.fromEntries(Object.keys(set).map((k) => [k, s[k]]))};
  });
  if (new Set(plan.map((x) => x.stage)).size !== plan.length) throw new Bad('plan에는 단계마다 한 줄만 있어야 해요.');
  return plan;
}
// 사람이 고른 줄만 설정에 넣고 다시 만들게 한다
async function apply(d, id, b, r2) {
  const t = (await talks(d, id)).find((x) => x.id === obj(b, '요청').talk), from = startAt(b.when ?? 'now');
  if (!t?.plan.length) throw new Bad('바꿀 것이 없어요.');
  const picks = list(b.stages, '단계', MAX_STAGES + 1, (x) => { const p = t.plan.find((y) => y.stage === x); if (!p) throw new Bad('바꿀 것에 없는 단계예요.'); return p; });
  if (!picks.length) throw new Bad('바꿀 단계를 골라 주세요.');
  const now = await load(d, id), v = view(now), steps = picks.filter((p) => p.stage), whole = picks.find((p) => !p.stage), cut = steps.filter((p) => p.redo === 'remove').map((p) => p.stage), redo = steps.filter((p) => p.redo !== 'remove');
  if (t.done) throw new Clash('이미 다시 만들게 한 내용이에요.');
  for (const p of steps) {
    const s = v.stages.find((x) => x.id === p.stage);
    if (!s) throw new Clash('그 사이 뺀 단계가 있어요. 다시 물어봐 주세요.');
    if (s.st[0] === 'm') throw new Clash(`"${s.name}" 단계를 만드는 중이에요. 끝난 뒤에 눌러 주세요.`);
  }
  await edit(d, id, (doc) => {
    if (whole && !!doc.hide_cards !== whole.was.hide_cards) throw new Clash('답이 나온 뒤에 제목 화면 설정을 바꾸셨어요. 다시 물어봐 주세요.');
    if (whole) doc.hide_cards = whole.set.hide_cards;
    for (const p of steps) {
      const s = stageOf(doc, p.stage);
      if (Object.keys(p.was).some((k) => s[k] !== p.was[k])) throw new Clash(`답이 나온 뒤에 "${s.name}" 단계를 고치셨어요. 고친 내용을 덮지 않게 멈췄으니 다시 물어봐 주세요.`);
      if ('say' in p.set) { s.old = {say: s.say, mine: s.mine}; s.mine = false; }
      Object.assign(s, p.set);
      if (p.redo !== 'remove' && !s.say.trim()) throw new Bad(`"${s.name}" 단계는 대본이 있어야 만들 수 있어요.`);
    }
    if (cut.length >= doc.stages.length) throw new Bad('단계는 하나 이상 있어야 해요.');
  }, () => [d.prepare('UPDATE docu_talk SET done = 1 WHERE id = ?').bind(t.id), ...redo.flatMap((p) => {
    const data = {fix: p.items, room: t.stage};
    return [...(p.redo === 'board' || !v.stages.find((x) => x.id === p.stage).board ? put(d, id, 'board', p.stage, data, from) : []), ...put(d, id, 'clip', p.stage, data, from)];
  })]);
  for (const s of cut) await removeStage(d, id, s, r2);
  const after = view(await load(d, id));
  if (after.final?.dirty && after.stages.every(done)) await d.batch(put(d, id, 'final', null, null, from)); // 다시 만들 단계가 없으면 바로 다시 잇는다
}
async function removeStage(d, id, s, r2) {
  const film = (await load(d, id)).outs.find((o) => o.kind === 'clip' && o.stage === s);
  await patch(d, id, {remove: s});
  if (film) await dropFilm(r2, filmKey(id, s, film.rev));
}

// ---------- 방송국 PC ----------
async function take(d, kinds, origin) {
  const now = Date.now();
  const {results} = await d.prepare("SELECT rev, job, kind, stage, data FROM docu_task WHERE state != 'fail' AND lease < ? ORDER BY kind = 'script' DESC, rev").bind(now).all();
  for (const t of results.filter((x) => kinds.includes(x.kind))) {
    const j = await load(d, t.job), v = view(j), s = v.stages.find((x) => x.id === t.stage);
    if (t.kind === 'clip' && s?.then) continue; // 시안이 나온 뒤에
    const data = t.data ? JSON.parse(t.data) : {}, no = why(v, t.kind, s);
    if (no) { await d.prepare("UPDATE docu_task SET state = 'fail', error = ? WHERE rev = ?").bind('그 사이 내용이 바뀌었어요. ' + no, t.rev).run(); continue; }
    const fp = s ? inputs(j.doc.stages.find((x) => x.id === t.stage), j.doc) : t.kind === 'final' ? clips(j) : '';
    const got = await d.prepare("UPDATE docu_task SET state = 'run', lease = ?, fp = ? WHERE rev = ? AND state != 'fail' AND lease < ?").bind(now + TAKEN, fp, t.rev, now).run();
    if (!got.meta.changes) continue; // 다른 연결이 먼저 받았다
    return {job: j.id, rev: t.rev, task: t.kind, stage: t.stage || null, write: data.write ?? null, topic: j.topic, note: j.note,
      recipe: {...JSON.parse(j.recipe), hide_cards: v.hide_cards, stages: v.stages.map((x) => ({id: x.id, name: x.name, goal: x.goal, sec: x.sec, anchor: x.anchor, say: x.say, speed: x.speed, direction: x.direction,
        bg: x.bg || j.doc.bg, refs: x.refs, pics: x.pics.map((p) => origin + p.url), ...(x.clip && {clip: origin + x.clip.preview, seconds: x.clip.seconds})}))},
      ...(ASKED.includes(t.kind) && {sources: v.sources}),
      ...(t.kind === 'chat' && {talk: (await talks(d, j.id, t.stage, 20)).map((x) => ({who: x.who, text: x.text, pic: x.pic && origin + x.pic, plan: x.plan.map(({was, ...p}) => p), done: x.done})), film: v.final && origin + v.final.preview}),
      ...(data.fix && {fix: data.fix}),
      upload: t.kind === 'upload' ? data : null, final: t.kind === 'upload' ? origin + v.final.preview : null};
  }
  return null;
}
async function next(d, b, origin) {
  const kinds = Array.isArray(b?.tasks) ? b.tasks : TASKS.filter((k) => !ASKED.includes(k)), end = Date.now() + WAIT.total;
  await setConf(d, 'pc', new Date().toISOString());
  for (const [k, conf] of [['upload', 'uploader'], ['chat', 'chatter']]) if (b?.tasks && kinds.includes(k)) await setConf(d, conf, Date.now());
  for (;;) {
    const t = await take(d, kinds, origin);
    if (t) return json(t);
    if (Date.now() + WAIT.step > end) return json({job: null});
    await new Promise((r) => setTimeout(r, WAIT.step));
  }
}

function ytUrl(v) {
  try { const u = new URL(v); if (u.protocol === 'https:' && ['youtu.be', 'youtube.com', 'www.youtube.com'].includes(u.hostname)) return u.href; } catch (e) {}
  throw new Bad('youtube: 유튜브 주소여야 해요.');
}
const source = (x, at) => {
  const url = str(obj(x, at).url, at + ' url', 1000, true);
  if (!/^https:\/\//.test(url) || !URL.canParse(url)) throw new Bad(`${at} url: https 주소여야 해요.`);
  return {title: str(x.title, at + ' title', 200, true), url, used_for: str(x.used_for, at + ' used_for', 200)};
};

const running = (d, id, rev) => d.prepare("SELECT * FROM docu_task WHERE rev = ? AND job = ? AND state = 'run'").bind(Number.isInteger(rev) ? rev : -1, id).first();
const stale = () => { throw new Clash('멈췄거나 이미 끝난 일이에요. 하던 일을 멈추고 다음 일을 받아 주세요.'); };

async function report(d, id, b, r2) {
  obj(b, '요청');
  const t = await running(d, id, b.rev);
  if (!t) stale();
  if (b.partial == null) await setConf(d, 'pc', new Date().toISOString()); // 오래 만드는 동안에는 /next 를 부르지 않는다
  const data = t.data ? JSON.parse(t.data) : {};
  const set = async (cols, ...v) => { if (!(await d.prepare(`UPDATE docu_task SET ${cols} WHERE rev = ? AND state = 'run'`).bind(...v, t.rev).run()).meta.changes) stale(); };
  if (b.error != null) {
    await set("state = 'fail', live = NULL, progress = NULL, error = ?", str(b.error, 'error', 300, true));
    if (t.kind === 'board') await d.prepare("DELETE FROM docu_task WHERE job = ? AND kind = 'clip' AND stage = ? AND state = 'wait'").bind(id, t.stage).run(); // 시안을 기다리던 영상
    return;
  }
  if (b.partial != null) {
    if (t.kind === 'chat') return set('lease = ?, live = ?', Date.now() + LEASE, JSON.stringify(text(3000, 'partial')(b.partial)));
    if (t.kind !== 'script') throw new Bad('partial은 대본이나 답을 쓸 때만 보내요.');
    const live = Object.fromEntries(Object.entries(obj(b.partial, 'partial')).filter(([k]) => data.write.includes(k)).map(([k, x]) => [k, text(1500, k)(x)]));
    return set('lease = ?, live = ?', Date.now() + LEASE, JSON.stringify(live));
  }
  if (b.stages != null) {
    const p = list(b.stages, 'stages', 20, (x, at) => {
      if (!['done', 'running', 'failed', 'pending'].includes(obj(x, at).state)) throw new Bad(`${at} state가 틀렸어요.`);
      return {label: str(x.label, at + ' label', 40, true), state: x.state};
    });
    return set('lease = ?, progress = ?', Date.now() + LEASE, JSON.stringify(p));
  }
  const r = obj(b.result, 'result'), end = d.prepare('DELETE FROM docu_task WHERE rev = ?').bind(t.rev);
  const keep = (body) => [d.prepare('INSERT OR REPLACE INTO docu_out (job, stage, kind, rev, fp, body) VALUES (?, ?, ?, ?, ?, ?)').bind(id, t.stage, t.kind, t.rev, t.fp, JSON.stringify(body)),
    d.prepare('UPDATE docu_job SET updated = ? WHERE id = ?').bind(new Date().toISOString(), id), end], out = (body) => d.batch(keep(body));
  if (t.kind === 'script') {
    const say = obj(r.say, 'say'), keys = Object.keys(say);
    if (keys.length !== data.write.length || !data.write.every((k) => Object.hasOwn(say, k))) throw new Bad('say에는 write에 적힌 단계가 모두, 그것만 있어야 해요.');
    for (const k of keys) str(say[k], k, 1500, true);
    const src = list(r.sources, 'sources', 20, source);
    return edit(d, id, (doc) => {
      for (const s of doc.stages) if (Object.hasOwn(say, s.id)) { s.old = {say: s.say, mine: s.mine}; s.say = say[s.id].trim(); s.mine = false; }
      const keep = t.stage ? doc.sources.filter((x) => !src.some((y) => y.url === x.url)) : [];
      doc.sources = [...keep, ...src].slice(-20);
    }, (j) => {
      if (data.board == null) return [end];
      const same = (s) => j.outs.some((o) => o.stage === s.id && (o.kind === 'clip' || o.kind === 'board' && o.fp === inputs(s, j.doc))); // 영상까지 나왔거나 그대로인 시안은 둔다
      return [end, ...j.doc.stages.filter((s) => s.say.trim() && !same(s)).flatMap((s) => put(d, id, 'board', s.id, null, data.board))];
    });
  }
  if (t.kind === 'board') {
    const p = await d.prepare('SELECT hash FROM docu_pic WHERE job = ? AND slot = ? AND rev = ?').bind(id, 'board-' + t.stage, t.rev).first();
    if (!p) throw new Bad('시안 그림을 먼저 보내 주세요.');
    return out({hash: p.hash});
  }
  if (t.kind === 'chat') {
    const plan = planOf(r.plan, (await load(d, id)).doc, t.stage);
    return d.batch([say(d, id, t.stage, 'ai', str(r.text, 'text', 3000, true), {plan}), end]);
  }
  if (t.kind === 'meta') {
    const yt = Object.fromEntries(['title', 'desc', 'comment', 'cards'].map((k) => [k, YT[k](r[k])]));
    return edit(d, id, (doc) => { doc.ytOld = doc.yt ?? null; doc.yt = {...doc.yt, ...yt}; }, () => [end]);
  }
  if (t.kind === 'upload') {
    const url = ytUrl(r.youtube), cid = r.comment_id ?? null; // 댓글을 못 달았으면 null
    if (cid !== null && !/^[\w.-]{1,100}$/.test(cid)) throw new Bad('comment_id: 유튜브 댓글 번호여야 해요.');
    return edit(d, id, (doc) => { doc.sent = {at: new Date().toISOString(), yt: data}; doc.open = false; }, () => [d.prepare('UPDATE docu_job SET youtube = ? WHERE id = ?').bind(url, id), ...keep({comment_id: cid})], true);
  }
  if (!Number.isFinite(r.seconds) || r.seconds <= 0) throw new Bad('seconds: 영상 길이(초)여야 해요.');
  const used = t.kind === 'clip' ? usedOf(r.used) : {}, did = r.did == null ? '' : str(r.did, 'did', 500);
  if (!r2) throw new Bad(NO_R2);
  if (!(await r2.head(filmKey(id, t.stage, t.rev)))) throw new Bad('영상을 먼저 보내 주세요.');
  const old = await d.prepare('SELECT rev FROM docu_out WHERE job = ? AND kind = ? AND stage = ?').bind(id, t.kind, t.stage).first('rev');
  await out({preview: `/api/docu/jobs/${id}/${t.stage ? 'clips/' + t.stage : 'final'}?rev=${t.rev}`, seconds: r.seconds, ...used});
  // 영상을 만들며 장면을 다시 짜 시안 그림도 새로 보냈으면 그것으로 바꾼다
  const pic = t.kind === 'clip' && await d.prepare('SELECT hash FROM docu_pic WHERE job = ? AND slot = ? AND rev = ?').bind(id, 'board-' + t.stage, t.rev).first('hash');
  if (pic) await d.prepare("UPDATE docu_out SET fp = ?, body = ? WHERE job = ? AND kind = 'board' AND stage = ?").bind(t.fp, JSON.stringify({hash: pic}), id, t.stage).run();
  if (old) await dropFilm(r2, filmKey(id, t.stage, old));
  // 단계 영상이 모두 나왔으면 이어 붙인다. 잇는 동안 바뀐 단계가 있으면 한 번 더 잇는다
  const v = view(await load(d, id)), at = v.stages.findIndex((s) => s.id === t.stage);
  if (did && data.fix && at >= 0) await say(d, id, data.room, 'did', `${at + 1}. ${v.stages[at].name}: ${did}`).run(); // 시킨 대화에 무엇을 바꿨는지 남긴다
  if (v.stages.every(done) && (!v.final || v.final.dirty)) await d.batch(put(d, id, 'final', null, null, 0));
  else if (t.kind === 'final' && !(await load(d, id)).doc.yt) await d.batch(put(d, id, 'meta', null, null, 0)); // 첫 완성본이면 유튜브에 올릴 글도 쓴다
}

// ---------- 영상 (비공개 R2 버킷 DOCU_VIDEO) ----------
// 여기서 지우는 것은 다시 만들었거나 뺀 단계의 영상뿐이다. 나머지는 버킷의 수명 규칙이 30일 뒤 지운다.
const NO_R2 = '서버에 영상 저장소(R2)가 아직 연결되지 않았어요.';
const filmKey = (id, stage, rev) => `${id}/${stage || 'final'}/${rev}.mp4`;
const dropFilm = (r2, key) => r2?.delete(key).catch(() => {}); // 못 지워도 수명 규칙이 지운다
async function putFilm(d, id, stage, rev, req, r2) {
  const t = await running(d, id, rev), size = +req.headers.get('content-length');
  if (!t) stale();
  if (t.kind !== (stage ? 'clip' : 'final') || t.stage !== stage) throw new Bad('이 영상을 만드는 중이 아니에요.');
  if (req.headers.get('content-type') !== 'video/mp4') throw new Bad('MP4 영상(Content-Type: video/mp4)만 받아요.');
  if (!(size > 0 && size <= MAX_FILM)) throw new Bad(`영상은 Content-Length를 붙여 ${MAX_FILM / 1024 / 1024}MB까지 보낼 수 있어요.`);
  await r2.put(filmKey(id, stage, rev), req.body);
}
// 앞뒤로 넘기려면 브라우저가 부탁한 조각(Range)만 206으로 준다
async function getFilm(id, stage, rev, req, r2) {
  let f;
  try { f = await r2.get(filmKey(id, stage, rev), {range: req.headers}); } catch (e) {
    if (!String(e.message).includes('(10039)')) throw e;
    return fail('invalid_request_error', '영상에 없는 구간이에요.', 416);
  }
  if (!f) return fail('not_found_error', '지워졌거나 없는 영상이에요.', 404);
  const part = req.headers.has('range') && f.range, from = part ? part.offset ?? Math.max(0, f.size - part.suffix) : 0, len = part ? part.length ?? f.size - from : f.size;
  return new Response(f.body, {status: part ? 206 : 200, headers: {'content-type': 'video/mp4', 'content-length': String(len), 'accept-ranges': 'bytes', etag: f.httpEtag,
    ...(part && {'content-range': `bytes ${from}-${from + len - 1}/${f.size}`}), 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=31536000, immutable'}});
}

// ---------- 그림 ----------
async function picture(req, max) {
  const big = () => { throw new Bad(`그림은 ${max / 1024}KB까지예요.`); };
  if (+(req.headers.get('content-length') || 0) > max) big();
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > max) big();
  const mime = sniff(bytes);
  if (!mime) throw new Bad('PNG, JPEG, WebP 그림만 받아요.');
  return {bytes, mime, hash: await sha(bytes)};
}
const putPic = (d, id, slot, p, rev = null) => d.prepare('INSERT OR REPLACE INTO docu_pic (job, slot, mime, data, hash, rev) VALUES (?, ?, ?, ?, ?, ?)').bind(id, slot, p.mime, p.bytes, p.hash, rev);

async function addRef(d, id, stage, req) {
  const p = await picture(req, MAX_REF), slot = 'r' + crypto.randomUUID().slice(0, 8);
  await edit(d, id, (doc) => {
    const s = stageOf(doc, stage);
    if (s.pics.length >= MAX_REFS) throw new Bad(`그림은 ${MAX_REFS}장까지 넣을 수 있어요.`);
    s.pics.push(slot);
  }, () => [putPic(d, id, slot, p)]);
}
async function getPic(d, id, slot) {
  const p = await d.prepare('SELECT mime, data FROM docu_pic WHERE job = ? AND slot = ?').bind(id, slot).first();
  if (!p) return fail('not_found_error', '없는 그림이에요.', 404);
  return new Response(new Uint8Array(p.data), {headers: {'content-type': p.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=31536000, immutable'}});
}

// ---------- 주소 ----------
// parts = /api/docu/ 뒤. 방송국 열쇠로 여는 주소를 먼저 보고, 나머지는 모두 기기 암호.
export async function docu(req, env, parts) {
  const url = new URL(req.url), m = req.method, [a, id, what, slot] = parts, at = m + ' ' + a + (id ? '/:id' : '') + (what ? '/' + what : '');
  const body = () => req.json().catch(() => null);
  const forPc = ['POST next', 'PUT recipes/:id', 'POST jobs/:id/report', 'PUT jobs/:id/pics', 'PUT jobs/:id/clips', 'PUT jobs/:id/final'].includes(at);
  const pc = (forPc || ['GET jobs/:id/pics', 'GET jobs/:id/clips', 'GET jobs/:id/final'].includes(at)) && await broadcasterOk(req, env);
  if (forPc && !pc) return fail('authentication_error', '방송국 열쇠가 맞지 않아요.', 401);
  if (!pc && !(await authed(req, env))) return locked();
  const d = await open(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  const r2 = env.DOCU_VIDEO, rev = +url.searchParams.get('rev');
  try {
    if (a === 'jobs' && id && !(await d.prepare('SELECT 1 AS x FROM docu_job WHERE id = ?').bind(id).first())) return gone();
    switch (at) {
      case 'POST next': return await next(d, await body(), url.origin);
      case 'PUT recipes/:id': {
        const r = obj(await body(), '레시피');
        if (r.id !== RECIPE.id || id !== r.id) throw new Bad(`id는 ${RECIPE.id}여야 해요.`);
        str(r.name, 'name', 40, true);
        if (!Number.isInteger(r.version) || !Number.isFinite(r.limits?.max_sec)) throw new Bad('version과 limits.max_sec이 필요해요.');
        const {stages, ...keep} = r; // 단계는 사이트가 원본
        if (JSON.stringify(keep).length > 1e5) throw new Bad('레시피는 100KB까지예요.');
        await setConf(d, 'recipe', keep);
        return json({ok: true});
      }
      case 'POST jobs/:id/report': await report(d, id, await body(), r2); return json({ok: true});
      case 'PUT jobs/:id/pics': {
        const t = await running(d, id, rev);
        if (!t) stale();
        if (!['board', 'clip'].includes(t.kind) || t.stage !== slot) throw new Bad('이 단계의 시안을 만드는 중이 아니에요.');
        await putPic(d, id, 'board-' + slot, await picture(req, MAX_BOARD), t.rev).run();
        return json({ok: true});
      }
      case 'PUT jobs/:id/clips': case 'PUT jobs/:id/final': case 'GET jobs/:id/clips': case 'GET jobs/:id/final': {
        if (!r2) return fail('hub_setup', NO_R2, 503);
        const stage = what === 'clips' ? slot : '';
        if (stage == null) break;
        if (m === 'GET') return await getFilm(id, stage, rev, req, r2);
        await putFilm(d, id, stage, rev, req, r2);
        return json({ok: true});
      }
      case 'GET jobs/:id/pics': return await getPic(d, id, slot);
      case 'GET jobs': return await jobList(d);
      case 'POST jobs': {
        const b = obj(await body(), '요청'), nid = 'd-' + Date.now().toString(36) + '-' + crypto.randomUUID().slice(0, 4), now = new Date().toISOString();
        let base = await getConf(d, 'base') || BASE;
        if (Array.isArray(base)) base = {stages: base}; // 전체 배경이 없던 때 저장한 틀
        await d.prepare('INSERT INTO docu_job (id, topic, note, recipe, doc, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(nid, str(b.topic, '주제', 80, true), str(b.note, '전체 지침', 1000),
          JSON.stringify(await getConf(d, 'recipe') || RECIPE), JSON.stringify(newDoc(base)), now, now).run();
        return json({id: nid});
      }
      case 'POST base': {
        const j = await load(d, String((await body())?.job));
        if (!j) return gone();
        await setConf(d, 'base', {bg: j.doc.bg, hide_cards: !!j.doc.hide_cards, stages: j.doc.stages.map(({name, sec, goal, anchor, bg}) => ({name, sec, goal, anchor, bg}))});
        return json({ok: true});
      }
      case 'GET jobs/:id': return await jobView(d, id);
      case 'PATCH jobs/:id': {
        const b = await body();
        await (b?.remove != null ? removeStage(d, id, b.remove, r2) : patch(d, id, b));
        return await jobView(d, id);
      }
      case 'POST jobs/:id/tasks': await addTasks(d, id, await body()); return await jobView(d, id);
      case 'POST jobs/:id/apply': await apply(d, id, await body(), r2); return await jobView(d, id);
      case 'POST jobs/:id/refs': if (url.searchParams.has('talk')) { // 물을 때 붙이는 캡처
        const pic = 'q' + crypto.randomUUID().slice(0, 8);
        await putPic(d, id, pic, await picture(req, MAX_REF)).run();
        return json({pic});
      }
      await addRef(d, id, url.searchParams.get('stage'), req); return await jobView(d, id);
      // 올리는 중에는 멈추지 않는다. 이미 올라갔는데 기록만 사라질 수 있다.
      // 멈추기는 만들던 일만(task와 stage를 주면 그 일만), {later: true}는 아침으로 미룬 예약만 지운다.
      case 'POST jobs/:id/stop': {
        const b = await body(), wait = b?.later === true, kind = TASKS.includes(b?.task) ? b.task : null;
        await d.prepare(`DELETE FROM docu_task WHERE job = ?1 AND kind != 'upload' AND ${wait ? '' : 'NOT '}(state = 'wait' AND lease > ?2) AND (kind = ?3 OR ?3 IS NULL AND kind != 'chat') AND (?4 IS NULL OR stage = ?4)`).bind(id, Date.now(), kind, typeof b?.stage === 'string' ? b.stage : null).run();
        return await jobView(d, id);
      }
      case 'POST jobs/:id/now': await d.prepare("UPDATE docu_task SET lease = 0 WHERE job = ? AND state = 'wait'").bind(id).run(); return await jobView(d, id);
    }
    return fail('not_found_error', '없는 주소예요.', 404);
  } catch (e) {
    if (e instanceof Bad) return fail('invalid_request_error', e.message, 400);
    if (e instanceof Clash) return fail('conflict_error', e.message, 409);
    throw e;
  }
}
