/* 공부 주제 등록 (D1 표 study_topic, study_unit)
 * - 주제 하나 = 차례(info) + 단원들(unit). 단원은 1번부터 차례대로 하나씩 붙고, 이미 있는 단원은 덮지 않는다(진도가 어긋나지 않게).
 * - 내용은 화면(hub/study/topics.js)이 Claude에게 받아 보낸 자료 모양(JSON)이다. HTML은 받지 않고, 아는 칸만 골라 저장한다.
 * - 읽기는 공개, 등록과 단원 붙이기는 기기 암호(functions/api/[[path]].js 가 먼저 확인). 배우는 이유(why)는 암호 넣은 기기에만 준다.
 * - 진도는 지금 있는 study_progress 를 주제 id 로 같이 쓴다.
 */
import {json, fail, db, authed} from './server.js';

const ID = /^t-[a-z0-9-]{1,38}$/;
const SHELLS = ['ubuntu', 'powershell', 'none'];

const ready = new WeakSet();
async function tdb(env) {
  const d = await db(env);
  if (d && !ready.has(d)) {
    await d.batch([
      d.prepare('CREATE TABLE IF NOT EXISTS study_topic (id TEXT PRIMARY KEY, info TEXT NOT NULL, created TEXT NOT NULL)'),
      d.prepare('CREATE TABLE IF NOT EXISTS study_unit (topic TEXT NOT NULL, n INTEGER NOT NULL, body TEXT NOT NULL, steps INTEGER NOT NULL, created TEXT NOT NULL, PRIMARY KEY (topic, n))')
    ]);
    ready.add(d);
  }
  return d;
}

// ---------- 모양 확인 ----------
export class Bad extends Error {}
export const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
export function str(v, name, max, need = false) {
  if (v == null) v = '';
  if (typeof v !== 'string') throw new Bad(`${name}: 글자여야 해요.`);
  v = v.trim();
  if (need && !v) throw new Bad(`${name}: 비어 있어요.`);
  if (v.length > max) throw new Bad(`${name}: ${max}자 이하여야 해요.`);
  return v;
}
export function list(v, name, max, fn) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > max) throw new Bad(`${name}: ${max}개 이하 목록이어야 해요.`);
  return v.map((x, i) => fn(x, `${name} ${i + 1}번`));
}
export function obj(v, name) { if (!isObj(v)) throw new Bad(`${name}: 모양이 잘못됐어요.`); return v; }

function cleanInfo(v) {
  obj(v, '차례');
  const units = list(v.units, 'units', 10, (x, at) => ({title: str(obj(x, at).title, at + ' title', 60, true), goal: str(x.goal, at + ' goal', 300, true)}));
  if (units.length < 2) throw new Bad('units: 단원이 2개 이상이어야 해요.');
  return {title: str(v.title, 'title', 80, true), desc: str(v.desc, 'desc', 300, true), why: str(v.why, 'why', 300), units};
}

function cleanUnit(v) {
  obj(v, '단원');
  const u = {
    goal: str(v.goal, 'goal', 400, true),
    need: list(v.need, 'need', 8, (x, at) => str(x, at, 200, true)),
    steps: list(v.steps, 'steps', 15, (x, at) => {
      obj(x, at);
      const cmd = str(x.cmd, at + ' cmd', 4000), shell = x.shell || 'none';
      if (!SHELLS.includes(shell)) throw new Bad(`${at} shell: ${SHELLS.join(', ')} 중 하나여야 해요.`);
      if (cmd && shell === 'none') throw new Bad(`${at} shell: 명령이 있으면 ubuntu나 powershell이어야 해요.`);
      return {title: str(x.title, at + ' title', 120, true), text: str(x.text, at + ' text', 1500), shell, cmd, out: str(x.out, at + ' out', 2000),
        stuck: list(x.stuck, at + ' stuck', 6, (s, a) => ({when: str(obj(s, a).when, a + ' when', 400, true), fix: str(s.fix, a + ' fix', 800, true)}))};
    }),
    sections: list(v.sections, 'sections', 8, (x, at) => {
      obj(x, at);
      let table = null;
      if (x.table != null) {
        obj(x.table, at + ' table');
        const head = list(x.table.head, at + ' table head', 6, (c, a) => str(c, a, 100));
        table = {head, rows: list(x.table.rows, at + ' table rows', 20, (r, a) => {
          const row = list(r, a, 6, (c, b) => str(c, b, 300));
          if (row.length !== head.length) throw new Bad(`${a}: 칸 수가 head와 달라요.`);
          return row;
        })};
        if (!head.length || !table.rows.length) table = null;
      }
      return {title: str(x.title, at + ' title', 120, true), text: str(x.text, at + ' text', 4000), table};
    }),
    terms: list(v.terms, 'terms', 8, (x, at) => ({name: str(obj(x, at).name, at + ' name', 80, true), desc: str(x.desc, at + ' desc', 300, true)})),
    quiz: list(v.quiz, 'quiz', 5, (x, at) => {
      const options = list(obj(x, at).options, at + ' options', 5, (o, a) => str(o, a, 300, true));
      if (options.length < 2) throw new Bad(`${at} options: 2개 이상이어야 해요.`);
      if (!Number.isInteger(x.answer) || x.answer < 0 || x.answer >= options.length) throw new Bad(`${at} answer: 정답 보기의 번호(0부터)여야 해요.`);
      return {q: str(x.q, at + ' q', 500, true), options, answer: x.answer, why: str(x.why, at + ' why', 800)};
    }),
    task: str(v.task, 'task', 1000),
    // 링크 하나 때문에 단원을 통째로 버리지 않는다. 열 수 없는 링크만 뺀다.
    sources: (Array.isArray(v.sources) ? v.sources : []).slice(0, 10).filter((x) => {
      if (!isObj(x) || typeof x.title !== 'string' || !x.title.trim() || typeof x.url !== 'string' || x.url.length > 2000) return false;
      try { return new URL(x.url).protocol === 'https:'; } catch (e) { return false; }
    }).map((x) => ({title: x.title.trim().slice(0, 200), url: x.url}))
  };
  if (!u.steps.length && !u.sections.length) throw new Bad('steps나 sections 중 하나는 있어야 해요.');
  return u;
}

// 체크 단계 이름. 화면(hub/study/topics.js)이 그리는 data-step 과 같아야 목록의 진도가 맞는다.
function stepIds(n, count) {
  const ids = [];
  for (let i = 1; i <= count; i++) ids.push(`u${n}-${i}`);
  return [...ids, `u${n}-done`];
}

// ---------- 주소마다 할 일 ----------
async function topicList(d) {
  const topics = (await d.prepare('SELECT id, info, created FROM study_topic ORDER BY created DESC, rowid DESC LIMIT 200').all()).results;
  const made = {};
  for (const u of (await d.prepare('SELECT topic, n, steps FROM study_unit').all()).results) (made[u.topic] = made[u.topic] || {})[u.n] = u.steps;
  return json({topics: topics.map((t) => {
    const i = JSON.parse(t.info), have = made[t.id] || {};
    return {id: t.id, title: i.title, desc: i.desc, added: t.created, weeks: i.units.map((u, k) => {
      const n = k + 1;
      return have[n] == null ? {n, title: u.title} : {n, title: u.title, steps: stepIds(n, have[n])};
    })};
  })});
}

const putUnit = (d, id, n, u, now) => d.prepare('INSERT INTO study_unit (topic, n, body, steps, created) VALUES (?, ?, ?, ?, ?)').bind(id, n, JSON.stringify(u), u.steps.length, now);

export async function topics(req, env, id) {
  const d = await tdb(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  const row = id && ID.test(id) ? await d.prepare('SELECT info FROM study_topic WHERE id = ?').bind(id).first() : null;
  if (id && !row) return fail('not_found_error', '없는 주제예요.', 404);
  const info = row && JSON.parse(row.info);

  if (req.method === 'GET') {
    if (!id) return topicList(d);
    if (!(await authed(req, env))) info.why = '';
    const units = {};
    for (const u of (await d.prepare('SELECT n, body FROM study_unit WHERE topic = ? ORDER BY n').bind(id).all()).results) units[u.n] = JSON.parse(u.body);
    return json({id, info, units});
  }

  const b = await req.json().catch(() => null), now = new Date().toISOString();
  try {
    obj(b, '요청');
    if (!id) {
      const i = cleanInfo(b.info), u = cleanUnit(b.unit);
      const nid = 't-' + Date.now().toString(36) + '-' + crypto.randomUUID().slice(0, 4);
      await d.batch([d.prepare('INSERT INTO study_topic (id, info, created) VALUES (?, ?, ?)').bind(nid, JSON.stringify(i), now), putUnit(d, nid, 1, u, now)]);
      return json({id: nid});
    }
    if (!Number.isInteger(b.n) || b.n < 1 || b.n > info.units.length) throw new Bad('차례에 없는 단원이에요.');
    const last = (await d.prepare('SELECT MAX(n) AS m FROM study_unit WHERE topic = ?').bind(id).first('m')) || 0;
    if (b.n <= last) return fail('conflict_error', '이미 만든 단원이에요. 새로고침해 주세요.', 409);
    if (b.n !== last + 1) throw new Bad('단원은 차례대로 만들어요.');
    await putUnit(d, id, b.n, cleanUnit(b.unit), now).run();
    return json({id});
  } catch (e) {
    if (e instanceof Bad) return fail('invalid_request_error', e.message, 400);
    throw e;
  }
}
