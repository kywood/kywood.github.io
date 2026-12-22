/* 일일 보고 DB 창구
 * - 김실장(muze)이 POST /api/daily 로 그날 보고(마크다운 그대로)를 보낸다. 열쇠: 비밀값 HUB_DAILY_TOKEN
 * - 화면(hub/daily/)과 묻기 봇은 GET /api/daily(목록), GET /api/daily/<날짜>(본문)를 읽는다. 읽기는 공개.
 * - 저장소 hub/daily/reports/ 의 정적 보고는 DB에 없는 날짜만 읽을 때마다 따라 복사한다(옛 방식과 함께 쓰는 동안).
 *   지운 날짜는 md를 비운 줄로 남겨 두어 정적 파일에서 되살아나지 않게 한다.
 */
import {json, fail, db} from './server.js';

const enc = new TextEncoder();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BYTES = 300 * 1024;
const KEEP = 5; // 날짜마다 남길 판 수
const IMPORT_MAX = 40; // 한 번에 정적 파일에서 옮길 날짜 수

const ready = new WeakSet();
async function ddb(env) {
  const d = await db(env);
  if (d && !ready.has(d)) {
    await d.batch([
      d.prepare('CREATE TABLE IF NOT EXISTS daily_report (date TEXT PRIMARY KEY, md TEXT, version INTEGER NOT NULL, updated TEXT NOT NULL)'),
      d.prepare('CREATE TABLE IF NOT EXISTS daily_report_version (date TEXT NOT NULL, v INTEGER NOT NULL, md TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY (date, v))')
    ]);
    ready.add(d);
  }
  return d;
}

export function okDate(s) {
  if (typeof s !== 'string' || !DATE.test(s)) return false;
  const t = new Date(s + 'T00:00:00Z');
  return !isNaN(t) && t.toISOString().slice(0, 10) === s;
}

async function hmac(msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode('hub-daily'), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
async function sameKey(a, b) {
  const x = await hmac(a), y = await hmac(b);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

// 저장소의 정적 보고 중 DB에 없는 날짜를 옮긴다. 실패해도 DB 내용만으로 답한다.
async function importStatic(d, env, origin) {
  if (!env.ASSETS) return;
  try {
    const r = await env.ASSETS.fetch(new Request(origin + '/hub/daily/reports/index.json'));
    if (!r.ok) return;
    const list = await r.json();
    if (!Array.isArray(list)) return;
    const have = new Set((await d.prepare('SELECT date FROM daily_report').all()).results.map((x) => x.date));
    const want = list.filter((x) => okDate(x) && !have.has(x)).slice(0, IMPORT_MAX);
    if (!want.length) return;
    const now = new Date().toISOString(), rows = [];
    for (const date of want) {
      const m = await env.ASSETS.fetch(new Request(origin + '/hub/daily/reports/' + date + '.md'));
      if (!m.ok) continue;
      const md = await m.text();
      if (!md.trim()) continue;
      rows.push(d.prepare('INSERT OR IGNORE INTO daily_report (date, md, version, updated) VALUES (?, ?, 1, ?)').bind(date, md, now));
      rows.push(d.prepare('INSERT OR IGNORE INTO daily_report_version (date, v, md, updated) VALUES (?, 1, ?, ?)').bind(date, md, now));
    }
    if (rows.length) await d.batch(rows);
  } catch (e) { /* 정적 파일은 보조일 뿐 */ }
}

const noDb = () => fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);

export async function dailyList(env, origin) {
  const d = await ddb(env);
  if (!d) return noDb();
  await importStatic(d, env, origin);
  const {results} = await d.prepare('SELECT date, version, updated, length(md) AS chars FROM daily_report WHERE md IS NOT NULL ORDER BY date DESC LIMIT 400').all();
  return json({dates: results.map((x) => ({date: x.date, version: x.version, updated: x.updated, chars: x.chars}))});
}

export async function dailyGet(env, origin, date) {
  if (!okDate(date)) return fail('not_found_error', '없는 날짜예요.', 404);
  const d = await ddb(env);
  if (!d) return noDb();
  let row = await d.prepare('SELECT date, md, version, updated FROM daily_report WHERE date = ?').bind(date).first();
  if (!row) { await importStatic(d, env, origin); row = await d.prepare('SELECT date, md, version, updated FROM daily_report WHERE date = ?').bind(date).first(); }
  if (!row || row.md == null) return fail('not_found_error', '그 날짜 보고는 없어요.', 404);
  return json({date: row.date, markdown: row.md, version: row.version, updated: row.updated});
}

export async function saveDaily(req, env) {
  if (!env.HUB_DAILY_TOKEN) return fail('hub_setup', '서버에 일일 보고 열쇠(HUB_DAILY_TOKEN)가 아직 없어요.', 503);
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ') || !(await sameKey(auth.slice(7), env.HUB_DAILY_TOKEN))) return fail('authentication_error', '일일 보고 열쇠가 맞지 않아요.', 401);
  const d = await ddb(env);
  if (!d) return noDb();
  const text = await req.text();
  if (enc.encode(text).length > MAX_BYTES + 4096) return fail('invalid_request_error', '본문이 너무 커요(보고는 300KB 이하).', 400);
  let b;
  try { b = JSON.parse(text); } catch (e) { return fail('invalid_request_error', 'JSON 모양이 아니에요.', 400); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return fail('invalid_request_error', '본문은 {"date": ..., "markdown": ...} 모양이어야 해요.', 400);
  if (!okDate(b.date)) return fail('invalid_request_error', 'date는 2026-12-20 같은 날짜여야 해요.', 400);
  const now = new Date().toISOString();
  const old = await d.prepare('SELECT version FROM daily_report WHERE date = ?').bind(b.date).first();

  if (b.remove === true) {
    if (old) await d.prepare('UPDATE daily_report SET md = NULL, updated = ? WHERE date = ?').bind(now, b.date).run();
    else await d.prepare('INSERT INTO daily_report (date, md, version, updated) VALUES (?, NULL, 0, ?)').bind(b.date, now).run();
    return json({ok: true, date: b.date, removed: true});
  }

  const md = b.markdown;
  if (typeof md !== 'string' || !md.trim()) return fail('invalid_request_error', 'markdown(보고 본문)이 비었어요.', 400);
  if (enc.encode(md).length > MAX_BYTES) return fail('invalid_request_error', '보고는 300KB 이하여야 해요.', 400);
  if (!/^## \[/m.test(md)) return fail('invalid_request_error', '"## [1] …" 같은 섹션 제목이 하나도 없어요. 지금 보고와 같은 모양으로 보내 주세요.', 400);

  const top = (await d.prepare('SELECT MAX(v) AS v FROM daily_report_version WHERE date = ?').bind(b.date).first('v')) || 0;
  const v = Math.max(top, old ? old.version : 0) + 1;
  await d.batch([
    d.prepare('INSERT INTO daily_report (date, md, version, updated) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(date) DO UPDATE SET md = ?2, version = ?3, updated = ?4').bind(b.date, md, v, now),
    d.prepare('INSERT INTO daily_report_version (date, v, md, updated) VALUES (?, ?, ?, ?)').bind(b.date, v, md, now),
    d.prepare('DELETE FROM daily_report_version WHERE date = ? AND v <= ?').bind(b.date, v - KEEP)
  ]);
  return json({ok: true, date: b.date, version: v, chars: md.length});
}
