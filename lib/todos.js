/* 할 일 창구 (/api/todos). 비서 에이전트가 wood의 할 일을 안내하고 관리한다.
 * - 쓰기: 비밀값 HUB_TODO_TOKENS = "이름:열쇠,이름:열쇠". 열쇠마다 이름이 기록(todo_log.who)에 남는다. 16자보다 짧은 열쇠는 무시한다.
 * - 읽기: 위 열쇠 또는 상황판 기기 암호 쿠키(상황판 "할 일" 화면은 보기 전용).
 * - 지우기는 휴지통(deleted_at), 30일 지나면 쓰기 때 정리한다. 열쇠마다 1분 60번까지.
 */
import {json, fail, db, authed, locked, hmac, same, kstDay} from './server.js';

const STATUS = ['open', 'doing', 'done'];
const PRIORITY = ['high', 'normal', 'low'];
const DUE = /^(\d{4})-(\d{2})-(\d{2})(T([01]\d|2[0-3]):[0-5]\d)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BODY = 20000, PER_MIN = 60, TRASH_DAYS = 30;
const FIELDS = ['title', 'note', 'status', 'priority', 'due', 'tags'];

let schemaDone = new WeakSet();
async function tdb(env) {
  const d = await db(env);
  if (d && !schemaDone.has(d)) {
    await d.batch([
      d.prepare(`CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
        priority TEXT NOT NULL DEFAULT 'normal', due TEXT, tags TEXT NOT NULL DEFAULT '[]', created_by TEXT NOT NULL, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, done_at TEXT, deleted_at TEXT)`),
      d.prepare('CREATE TABLE IF NOT EXISTS todo_log (n INTEGER PRIMARY KEY AUTOINCREMENT, todo_id TEXT NOT NULL, at TEXT NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL, changes TEXT)'),
      d.prepare('CREATE INDEX IF NOT EXISTS todo_log_id ON todo_log (todo_id, n)'),
      d.prepare('CREATE TABLE IF NOT EXISTS todo_rate (minute TEXT NOT NULL, who TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (minute, who))')
    ]);
    schemaDone.add(d);
  }
  return d;
}

// 열쇠 → 이름. 맞는 열쇠가 없으면 ''.
async function whoByToken(req, env) {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return '';
  const given = await hmac('hub-todo', auth.slice(7).trim());
  let who = '';
  for (const part of String(env.HUB_TODO_TOKENS || '').split(',')) {
    const i = part.indexOf(':');
    if (i < 1) continue;
    const name = part.slice(0, i).trim(), tok = part.slice(i + 1).trim();
    if (!name || tok.length < 16) continue;
    if (same(given, await hmac('hub-todo', tok)) && !who) who = name;
  }
  return who;
}

const bad = (m) => fail('invalid_request_error', m, 400);
const notFound = () => fail('not_found_error', '그 할 일이 없어요.', 404);
const newId = () => 't_' + [...crypto.getRandomValues(new Uint8Array(10))].map((b) => '0123456789abcdefghijklmnopqrstuvwxyz'[b % 36]).join('');
const nowKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16);

function okDue(v) {
  const m = DUE.exec(v);
  if (!m) return false;
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return dt.getUTCMonth() === +m[2] - 1 && dt.getUTCDate() === +m[3];
}

// 들어온 칸을 검사해 고친 값만 돌려준다. 오류면 문자열.
function clean(b, creating) {
  if (b == null || typeof b !== 'object' || Array.isArray(b)) return '내용은 JSON 객체여야 해요.';
  const out = {};
  if (creating || 'title' in b) {
    if (typeof b.title !== 'string' || !b.title.trim()) return 'title(제목)이 있어야 해요.';
    if (b.title.trim().length > 200) return 'title은 200자까지예요.';
    out.title = b.title.trim();
  }
  if ('note' in b) {
    if (b.note != null && typeof b.note !== 'string') return 'note는 글자여야 해요.';
    if ((b.note || '').length > 4000) return 'note는 4000자까지예요.';
    out.note = b.note || '';
  }
  if ('status' in b) { if (!STATUS.includes(b.status)) return 'status는 open, doing, done 중 하나예요.'; out.status = b.status; }
  if ('priority' in b) { if (!PRIORITY.includes(b.priority)) return 'priority는 high, normal, low 중 하나예요.'; out.priority = b.priority; }
  if ('due' in b) {
    if (b.due != null && b.due !== '' && !(typeof b.due === 'string' && okDue(b.due))) return 'due는 YYYY-MM-DD 또는 YYYY-MM-DDTHH:MM(한국 시간)이에요.';
    out.due = b.due || null;
  }
  if ('tags' in b) {
    const t = b.tags == null ? [] : b.tags;
    if (!Array.isArray(t) || t.length > 10 || !t.every((x) => typeof x === 'string' && x.trim() && x.trim().length <= 30)) return 'tags는 30자 이하 글자 목록(10개까지)이에요.';
    out.tags = [...new Set(t.map((x) => x.trim()))];
  }
  return out;
}

function view(r) {
  if (!r) return null;
  const {tags, ...rest} = r;
  return {...rest, tags: JSON.parse(tags || '[]')};
}
async function getRow(d, id) { return d.prepare('SELECT * FROM todos WHERE id = ?').bind(id).first(); }
async function log(d, id, who, action, changes) {
  await d.prepare('INSERT INTO todo_log (todo_id, at, who, action, changes) VALUES (?, ?, ?, ?, ?)')
    .bind(id, new Date().toISOString(), who, action, changes ? JSON.stringify(changes) : null).run();
}

// 상태가 바뀌면 done_at을 맞춘다.
function applyStatus(old, next, set) {
  if (!next || next === old.status) return;
  set.done_at = next === 'done' ? new Date().toISOString() : null;
}

async function update(d, id, who, patch, action = 'update') {
  const old = await getRow(d, id);
  if (!old || old.deleted_at) return notFound();
  const set = {}, changes = {};
  for (const k of FIELDS) {
    if (!(k in patch)) continue;
    const nv = k === 'tags' ? JSON.stringify(patch.tags) : patch[k];
    if (nv === old[k]) continue;
    set[k] = nv;
    changes[k] = k === 'tags' ? [JSON.parse(old.tags), patch.tags] : [old[k], nv];
  }
  applyStatus(old, patch.status, set);
  if (!Object.keys(changes).length) return json(view(old));
  set.updated_at = new Date().toISOString();
  const keys = Object.keys(set);
  await d.prepare(`UPDATE todos SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...keys.map((k) => set[k]), id).run();
  await log(d, id, who, action, changes);
  return json(view(await getRow(d, id)));
}

function listQuery(p) {
  const where = [], args = [];
  if (p.get('deleted') === '1') where.push('deleted_at IS NOT NULL');
  else {
    where.push('deleted_at IS NULL');
    const st = (p.get('status') || 'open,doing').split(',').map((s) => s.trim());
    if (!st.includes('all')) {
      if (!st.every((s) => STATUS.includes(s))) return 'status는 open, doing, done, all을 쉼표로 이어 써요.';
      where.push(`status IN (${st.map(() => '?').join(',')})`); args.push(...st);
    }
  }
  if (p.get('tag')) { where.push('EXISTS (SELECT 1 FROM json_each(todos.tags) WHERE value = ?)'); args.push(p.get('tag')); }
  if (p.get('due_before')) {
    if (!okDue(p.get('due_before'))) return 'due_before는 YYYY-MM-DD예요.';
    where.push('due IS NOT NULL AND due < ?'); args.push(p.get('due_before'));
  }
  if (p.get('q')) { where.push('(instr(lower(title), lower(?)) > 0 OR instr(lower(note), lower(?)) > 0)'); args.push(p.get('q'), p.get('q')); }
  const limit = Math.min(Math.max(parseInt(p.get('limit')) || 200, 1), 500);
  return {sql: `SELECT * FROM todos WHERE ${where.join(' AND ')} ORDER BY ${ORDER} LIMIT ${limit}`, args};
}
const ORDER = `CASE status WHEN 'done' THEN 1 ELSE 0 END, done_at DESC, due IS NULL, due, CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, created_at`;

async function summary(d, p) {
  const day = p.get('date') || kstDay();
  if (!DAY.test(day) || !okDue(day)) return bad('date는 YYYY-MM-DD예요.');
  // done_at은 UTC로 저장되니, 한국 날짜 하루를 UTC 구간으로 바꾼다.
  const from = new Date(Date.parse(day + 'T00:00:00+09:00')).toISOString(), to = new Date(Date.parse(day + 'T00:00:00+09:00') + 86400e3).toISOString();
  const all = async (q, ...a) => (await d.prepare(q).bind(...a).all()).results.map(view);
  const open = await all(`SELECT * FROM todos WHERE deleted_at IS NULL AND status != 'done' ORDER BY ${ORDER}`);
  const done_today = await all(`SELECT * FROM todos WHERE deleted_at IS NULL AND status = 'done' AND done_at >= ? AND done_at < ? ORDER BY done_at`, from, to);
  const now = nowKst();
  const overdue = open.filter((t) => t.due && (t.due.length === 10 ? t.due < now.slice(0, 10) : t.due < now));
  return json({date: day, open, done_today, overdue});
}

async function tooMany(d, who) {
  const minute = new Date().toISOString().slice(0, 16);
  await d.batch([
    d.prepare('DELETE FROM todo_rate WHERE minute < ?').bind(minute),
    d.prepare('INSERT INTO todo_rate (minute, who, n) VALUES (?, ?, 1) ON CONFLICT(minute, who) DO UPDATE SET n = n + 1').bind(minute, who)
  ]);
  return (await d.prepare('SELECT n FROM todo_rate WHERE minute = ? AND who = ?').bind(minute, who).first('n')) > PER_MIN;
}

async function purgeTrash(d) {
  const cut = new Date(Date.now() - TRASH_DAYS * 86400e3).toISOString();
  await d.batch([
    d.prepare('DELETE FROM todo_log WHERE todo_id IN (SELECT id FROM todos WHERE deleted_at IS NOT NULL AND deleted_at < ?)').bind(cut),
    d.prepare('DELETE FROM todos WHERE deleted_at IS NOT NULL AND deleted_at < ?').bind(cut)
  ]);
}

// parts: /api/todos 뒤 경로 조각
export async function todos(req, env, parts) {
  if (!env.HUB_TODO_TOKENS) return fail('hub_setup', '서버에 할 일 열쇠(HUB_TODO_TOKENS)가 아직 없어요.', 503);
  const who = await whoByToken(req, env);
  const bearer = (req.headers.get('authorization') || '').startsWith('Bearer ');
  if (!who && bearer) return fail('authentication_error', '할 일 열쇠가 맞지 않아요.', 401);
  if (!who && !(await authed(req, env))) return locked(); // 상황판 기기: 암호 창을 띄우게
  const d = await tdb(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  if (who && await tooMany(d, who)) return fail('rate_limit_error', '너무 자주 불렀어요. 1분에 60번까지예요.', 429);

  const m = req.method, url = new URL(req.url), [id, sub, extra] = parts;
  const write = !(m === 'GET' || m === 'HEAD');
  if (write && !who) return fail('permission_error', '상황판에서는 볼 수만 있어요. 고치기는 비서에게 말해 주세요.', 403);
  let body = {};
  if (write) {
    const text = await req.text();
    if (text.length > MAX_BODY) return bad('보낸 내용이 너무 커요.');
    if (text.trim()) { try { body = JSON.parse(text); } catch (e) { return bad('JSON 형식이 아니에요.'); } }
    if (body == null || typeof body !== 'object' || Array.isArray(body)) return bad('내용은 JSON 객체여야 해요.');
    await purgeTrash(d);
  }
  if (extra) return fail('not_found_error', '없는 주소예요.', 404);

  if (!id) {
    if (m === 'GET') {
      const q = listQuery(url.searchParams);
      if (typeof q === 'string') return bad(q);
      return json({todos: (await d.prepare(q.sql).bind(...q.args).all()).results.map(view)});
    }
    if (m === 'POST') {
      const c = clean(body, true);
      if (typeof c === 'string') return bad(c);
      const t = new Date().toISOString(), nid = newId();
      const row = {id: nid, title: c.title, note: c.note || '', status: c.status || 'open', priority: c.priority || 'normal', due: c.due || null,
        tags: JSON.stringify(c.tags || []), created_by: who, created_at: t, updated_at: t, done_at: c.status === 'done' ? t : null, deleted_at: null};
      const k = Object.keys(row);
      await d.prepare(`INSERT INTO todos (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).bind(...k.map((x) => row[x])).run();
      await log(d, nid, who, 'add', null);
      return json(view(row), 201);
    }
    return fail('invalid_request_error', '이 주소는 GET과 POST만 받아요.', 405);
  }
  if (id === 'summary' && !sub && m === 'GET') return summary(d, url.searchParams);

  if (!sub) {
    if (m === 'GET') {
      const r = await getRow(d, id);
      if (!r) return notFound();
      const {results} = await d.prepare('SELECT at, who, action, changes FROM todo_log WHERE todo_id = ? ORDER BY n').bind(id).all();
      return json({...view(r), log: results.map((x) => ({...x, changes: x.changes ? JSON.parse(x.changes) : null}))});
    }
    if (m === 'PATCH' || m === 'POST') {
      const c = clean(body, false);
      if (typeof c === 'string') return bad(c);
      return update(d, id, who, c);
    }
    if (m === 'DELETE') return trash(d, id, who, true);
  }
  if (m === 'POST' && sub === 'delete') return trash(d, id, who, true);
  if (m === 'POST' && sub === 'restore') return trash(d, id, who, false);
  if (m === 'POST' && sub === 'complete') {
    const c = clean('note' in body ? {note: body.note} : {}, false);
    if (typeof c === 'string') return bad(c);
    return update(d, id, who, {...c, status: body.undo ? 'open' : 'done'}, body.undo ? 'reopen' : 'complete');
  }
  return fail('not_found_error', '없는 주소예요.', 404);
}

async function trash(d, id, who, del) {
  const r = await getRow(d, id);
  if (!r || (del ? r.deleted_at : !r.deleted_at)) return notFound();
  const t = new Date().toISOString();
  await d.prepare('UPDATE todos SET deleted_at = ?, updated_at = ? WHERE id = ?').bind(del ? t : null, t, id).run();
  await log(d, id, who, del ? 'delete' : 'restore', null);
  return json(view(await getRow(d, id)));
}
