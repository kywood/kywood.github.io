/* 일일 보고 스크랩 (D1 표 daily_scrap)
 * - 담을 때의 글을 그대로 복사해 두어, 보고가 나중에 바뀌거나 지워져도 남는다.
 * - 기기 암호를 넣은 기기만 부른다(functions/api/[[path]].js 가 먼저 확인한다).
 * - key 는 화면(hub/daily/scrap.js 의 keyOf)이 만든 항목 이름표. 같은 이름표는 하나만 둔다.
 */
import {json, fail, db} from './server.js';
import {okDate} from './daily.js';

const LIST_MAX = 1000;
const bad = (m) => fail('invalid_request_error', m, 400);
const str = (v, max) => typeof v === 'string' && v.length <= max;

const ready = new WeakSet();
async function sdb(env) {
  const d = await db(env);
  if (d && !ready.has(d)) {
    await d.prepare('CREATE TABLE IF NOT EXISTS daily_scrap (key TEXT PRIMARY KEY, cat INTEGER NOT NULL, date TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, memo TEXT NOT NULL, created TEXT NOT NULL)').run();
    ready.add(d);
  }
  return d;
}

function okUrl(s) {
  if (s === '') return true;
  if (!str(s, 2000)) return false;
  try { return /^https?:$/.test(new URL(s).protocol); } catch (e) { return false; }
}

export async function scraps(req, env) {
  const d = await sdb(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);

  if (req.method === 'GET') {
    const {results} = await d.prepare('SELECT key, cat, date, title, body, url, memo, created FROM daily_scrap ORDER BY created DESC, rowid DESC LIMIT ?').bind(LIST_MAX).all();
    return json({scraps: results.map((x) => ({...x}))});
  }

  const b = await req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) return bad('JSON 모양이 아니에요.');
  if (!str(b.key, 600) || !b.key) return bad('항목 이름표(key)가 잘못됐어요.');

  if (req.method === 'POST') {
    const {memo = '', created = new Date().toISOString()} = b;
    if (!Number.isInteger(b.cat) || b.cat < 1 || b.cat > 99) return bad('섹션 번호가 잘못됐어요.');
    if (!okDate(b.date)) return bad('날짜가 잘못됐어요.');
    if (!str(b.title, 500) || !b.title.trim()) return bad('제목은 1~500자여야 해요.');
    if (!str(b.body, 6000)) return bad('설명은 6000자 이하여야 해요.');
    if (!okUrl(b.url)) return bad('링크가 잘못됐어요.');
    if (!str(memo, 200)) return bad('메모는 200자 이하여야 해요.');
    // created 는 뺀 것을 되돌릴 때만 온다(원래 순서 지키기)
    if (!str(created, 24) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(created) || isNaN(Date.parse(created))) return bad('담은 시각이 잘못됐어요.');
    await d.prepare('INSERT OR IGNORE INTO daily_scrap (key, cat, date, title, body, url, memo, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(b.key, b.cat, b.date, b.title, b.body, b.url, memo.trim(), created).run();
    return json({scrap: {...await d.prepare('SELECT key, cat, date, title, body, url, memo, created FROM daily_scrap WHERE key = ?').bind(b.key).first()}});
  }
  if (req.method === 'PATCH') {
    if (!str(b.memo, 200)) return bad('메모는 200자 이하여야 해요.');
    if (!(await d.prepare('SELECT key FROM daily_scrap WHERE key = ?').bind(b.key).first())) return fail('not_found_error', '스크랩에 없는 항목이에요.', 404);
    await d.prepare('UPDATE daily_scrap SET memo = ? WHERE key = ?').bind(b.memo.trim(), b.key).run();
    return json({ok: true});
  }
  await d.prepare('DELETE FROM daily_scrap WHERE key = ?').bind(b.key).run();
  return json({ok: true});
}
