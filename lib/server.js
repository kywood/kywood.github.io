/* wood-hub 서버 (Cloudflare Pages Functions에서 쓴다)
 * - 비밀값(대시보드 → 설정 → 변수 및 비밀): ANTHROPIC_API_KEY, GITHUB_TOKEN, HUB_PASSWORD, HUB_BROADCAST_TOKEN(방송국 PC가 보낼 때), HUB_DAILY_TOKEN(김실장이 일일 보고를 보낼 때), GOOGLE_TTS_KEY(일일 보고 읽어주기)
 * - 선택 변수: DAILY_LIMIT_USD (기본 5), TTS_MONTH_CHARS (기본 800000)
 * - D1 바인딩 이름: DB
 * 이 파일에는 비밀이 없다. 키와 토큰은 서버에서만 쓰고 브라우저로 돌려보내지 않는다.
 */
import {checkStudioInfo} from './studio.js';

const enc = new TextEncoder();

// 달러 / 100만 토큰. 웹 검색은 회당. 표에 없는 모델은 받지 않는다(요금을 셀 수 없어서).
// 요청은 claude-opus-5-5만 받지만, 서버 쪽 대체(fallbacks)로 다른 모델이 답하면 그 모델 값으로 센다. 모르는 모델은 비싼 쪽(FALLBACK_PRICE)으로 센다.
const PRICE = {
  'claude-opus-5-5': {in: 4, out: 20, cr: 0.2, cw: 5}
};
const FALLBACK_PRICE = {
  'claude-opus-5': {in: 5, out: 25, cr: 0.5, cw: 6.25},
  'claude-opus-4-8': {in: 5, out: 25, cr: 0.5, cw: 6.25},
  'claude-sonnet-5-5': {in: 2, out: 10, cr: 0.1, cw: 2.5},
  'claude-sonnet-5': {in: 2, out: 10, cr: 0.2, cw: 2.5}
};
const UNKNOWN_PRICE = {in: 10, out: 50, cr: 1, cw: 12.5};
const SEARCH_USD = 0.01;
const MAX_LOGIN_FAILS = 10; // 하루, IP마다

export function json(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), {status, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers}});
}
// 브라우저가 구분할 수 있게 error.type을 붙인다: hub_locked(암호 필요), hub_budget(하루 한도), hub_setup(서버 설정 빠짐)
export function fail(type, message, status) {
  return json({type: 'error', error: {type, message}}, status);
}

export function kstDay(t = Date.now()) { return new Date(t + 9 * 3600e3).toISOString().slice(0, 10); }

// ---------- DB ----------
const schemaReady = new WeakSet(); // DB 바인딩마다 한 번
export async function db(env) {
  if (!env.DB) return null;
  if (!schemaReady.has(env.DB)) {
    await env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS papers (slug TEXT PRIMARY KEY, meta TEXT NOT NULL, html TEXT NOT NULL, pos REAL NOT NULL, updated TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, usd REAL NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS login_fails (day TEXT NOT NULL, ip TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, ip))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS broadcast (date TEXT PRIMARY KEY, info TEXT, run TEXT, updated TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS broadcast_version (key TEXT NOT NULL, v INTEGER NOT NULL, info TEXT, run TEXT, updated TEXT NOT NULL, PRIMARY KEY (key, v))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS study_progress (course TEXT NOT NULL, step TEXT NOT NULL, done_at TEXT NOT NULL, PRIMARY KEY (course, step))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS tts_cache (key TEXT PRIMARY KEY, audio TEXT NOT NULL, created TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS tts_usage (month TEXT PRIMARY KEY, chars INTEGER NOT NULL DEFAULT 0)')
    ]);
    schemaReady.add(env.DB);
  }
  return env.DB;
}

// ---------- 암호와 기기 쿠키 ----------
function b64url(buf) {
  let s = ''; for (const c of new Uint8Array(buf)) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
function same(a, b) {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
function cookie(req, name) {
  const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : '';
}
const COOKIE = 'hub_s';
const MAX_AGE = 400 * 86400; // 브라우저가 허용하는 최대

// 쿠키 = 만료시각.서명. 서명 열쇠가 암호라서, 암호를 바꾸면 모든 기기가 다시 암호를 넣어야 한다.
export async function authed(req, env) {
  if (!env.HUB_PASSWORD) return false;
  const [exp, sig] = cookie(req, COOKIE).split('.');
  if (!exp || !sig || !(+exp > Date.now())) return false;
  return same(sig, await hmac(env.HUB_PASSWORD, 'hub-session:' + exp));
}

export async function login(req, env) {
  if (!env.HUB_PASSWORD) return fail('hub_setup', '서버에 암호(HUB_PASSWORD)가 아직 없어요.', 503);
  const d = await db(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  const ip = req.headers.get('cf-connecting-ip') || 'unknown', day = kstDay();
  const row = await d.prepare('SELECT n FROM login_fails WHERE day = ? AND ip = ?').bind(day, ip).first();
  if (row && row.n >= MAX_LOGIN_FAILS) return fail('hub_locked', '오늘은 암호를 너무 많이 틀렸어요. 내일 다시 해 주세요.', 429);
  const body = await req.json().catch(() => ({}));
  const ok = same(await hmac('hub-pw', String(body.password || '')), await hmac('hub-pw', env.HUB_PASSWORD));
  if (!ok) {
    await d.prepare('INSERT INTO login_fails (day, ip, n) VALUES (?, ?, 1) ON CONFLICT(day, ip) DO UPDATE SET n = n + 1').bind(day, ip).run();
    return fail('hub_locked', '암호가 맞지 않아요.', 401);
  }
  const exp = Date.now() + MAX_AGE * 1000;
  const val = exp + '.' + await hmac(env.HUB_PASSWORD, 'hub-session:' + exp);
  return json({ok: true}, 200, {'set-cookie': `${COOKIE}=${val}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Strict`});
}

export function logout() {
  return json({ok: true}, 200, {'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`});
}

export const locked = () => fail('hub_locked', '이 기기에서 암호를 한 번 넣어 주세요.', 401);

// ---------- 하루 요금 ----------
export function limitUsd(env) { const n = parseFloat(env.DAILY_LIMIT_USD); return n > 0 ? n : 5; }

export async function spentToday(d) {
  const r = await d.prepare('SELECT usd, calls FROM usage WHERE day = ?').bind(kstDay()).first();
  return {usd: r ? r.usd : 0, calls: r ? r.calls : 0};
}

export function costOf(model, u) {
  if (!u) return 0;
  const p = PRICE[model] || FALLBACK_PRICE[model] || UNKNOWN_PRICE;
  const cw = typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : 0;
  return ((u.input_tokens || 0) * p.in + (u.output_tokens || 0) * p.out + (u.cache_read_input_tokens || 0) * p.cr + cw * p.cw) / 1e6 +
    ((u.server_tool_use && u.server_tool_use.web_search_requests) || 0) * SEARCH_USD;
}

async function addSpend(d, usd, calls = 1) {
  await d.prepare('INSERT INTO usage (day, usd, calls) VALUES (?1, ?2, ?3) ON CONFLICT(day) DO UPDATE SET usd = usd + ?2, calls = calls + ?3').bind(kstDay(), usd, calls).run();
}

// 부르기 전에 이 요청이 낼 수 있는 요금을 먼저 잡아 두고(출력 최대치 + 입력 어림), 끝나면 실제 요금으로 맞춘다.
// 그래서 동시에 여러 요청이 와도, 브라우저가 중간에 끊어도 하루 한도를 크게 넘지 않는다.
function reserveOf(body, text) {
  const p = PRICE[body.model];
  return ((Number(body.max_tokens) || 16000) * p.out + Math.ceil(text.length / 2) * p.in) / 1e6;
}

// 스트림을 끝까지 읽으며 usage만 모은다. message_start에 입력 토큰, message_delta에 누적 출력·검색 횟수가 온다.
async function countStream(d, model, stream, reserved) {
  const reader = stream.getReader(), dec = new TextDecoder();
  let buf = '', usage = {}, finished = false;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      buf += dec.decode(value, {stream: true});
      let cut;
      while ((cut = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, cut); buf = buf.slice(cut + 1);
        if (!line.startsWith('data:') || line.indexOf('"usage"') < 0) continue;
        try {
          const ev = JSON.parse(line.slice(5));
          if (ev.type === 'message_start' && ev.message) { usage = {...usage, ...ev.message.usage}; if (ev.message.model) model = ev.message.model; }
          else if (ev.type === 'message_delta' && ev.usage) usage = {...usage, ...ev.usage};
        } catch (e) {}
      }
    }
    finished = true;
  } finally {
    const cost = costOf(model, usage);
    // 끝까지 받았으면 실제 요금으로 맞추고, 중간에 끊겼으면 잡아 둔 요금보다 줄이지 않는다.
    await addSpend(d, finished ? cost - reserved : Math.max(0, cost - reserved), 0);
  }
}

// ---------- Claude ----------
export async function claude(req, env, ctx) {
  if (!env.ANTHROPIC_API_KEY) return fail('hub_setup', '서버에 Claude 키(ANTHROPIC_API_KEY)가 아직 없어요.', 503);
  const d = await db(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않아 하루 한도를 셀 수 없어요.', 503);
  const text = await req.text();
  let body; try { body = JSON.parse(text); } catch (e) { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('invalid_request_error', '요청 형식이 잘못됐어요.', 400);
  if (!PRICE[body.model]) return fail('invalid_request_error', '이 서버에서 쓸 수 없는 모델이에요: ' + body.model, 400);
  const lim = limitUsd(env), s = await spentToday(d);
  if (s.usd >= lim) return fail('hub_budget', `오늘 쓸 수 있는 ${lim}달러를 다 썼어요 (지금 ${s.usd.toFixed(2)}달러). 한국 시간 자정에 다시 열려요.`, 429);
  const reserved = reserveOf(body, text);
  await addSpend(d, reserved);
  const h = {'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': req.headers.get('anthropic-version') || '2026-10-21'};
  const beta = req.headers.get('anthropic-beta'); if (beta) h['anthropic-beta'] = beta;
  let r;
  try { r = await fetch('https://api.anthropic.com/v1/messages', {method: 'POST', headers: h, body: text}); }
  catch (e) { await addSpend(d, -reserved, 0); throw e; }
  if (!r.ok) await addSpend(d, -reserved, 0); // 실패한 요청은 요금이 없다
  if (r.status === 401 || r.status === 403) return fail('hub_setup', '서버에 넣은 Claude 키가 맞지 않아요. 대시보드에서 ANTHROPIC_API_KEY를 확인해 주세요.', 502);
  if (!r.ok) return new Response(r.body, {status: r.status, headers: {'content-type': r.headers.get('content-type') || 'application/json'}});
  if (body.stream) {
    const [a, b] = r.body.tee();
    ctx.waitUntil(countStream(d, body.model, b, reserved));
    return new Response(a, {status: 200, headers: {'content-type': 'text/event-stream', 'cache-control': 'no-store'}});
  }
  const out = await r.text();
  let cost = reserved;
  try { const m = JSON.parse(out); cost = costOf(m.model || body.model, m.usage); } catch (e) {}
  await addSpend(d, cost - reserved, 0);
  return new Response(out, {status: 200, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}});
}

// ---------- GitHub ----------
export async function github(req, env, rest) {
  if (!env.GITHUB_TOKEN) return fail('hub_setup', '서버에 GitHub 토큰(GITHUB_TOKEN)이 아직 없어요.', 503);
  const u = new URL(req.url);
  const h = {
    Authorization: 'Bearer ' + env.GITHUB_TOKEN,
    Accept: req.headers.get('accept') || 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'wood-hub'
  };
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  if (hasBody) h['Content-Type'] = 'application/json';
  const r = await fetch('https://api.github.com/' + rest + u.search, {method: req.method, headers: h, body: hasBody ? await req.text() : undefined});
  const out = new Headers({'cache-control': 'no-store'});
  for (const k of ['content-type', 'x-ratelimit-remaining', 'x-ratelimit-reset']) { const v = r.headers.get(k); if (v) out.set(k, v); }
  const link = r.headers.get('link'); if (link) out.set('link', link.split('https://api.github.com/').join(u.origin + '/api/gh/'));
  return new Response(r.body, {status: r.status, headers: out});
}

// ---------- 논문 ----------
// 처음 한 번, 저장소에 정적 파일로 있던 논문들을 DB로 옮긴다. 정적 파일은 지우지 않는다(옛 주소용).
// 그 뒤에도 저장소 목록에 새로 생긴 논문(DB에 없는 slug)이 있으면 그것만 가져온다.
async function importStatic(d, env, origin) {
  const r = await env.ASSETS.fetch(new Request(origin + '/hub/papers/index.json'));
  if (!r.ok) return;
  const list = await r.json().catch(() => []);
  if (!Array.isArray(list) || !list.length) return;
  const {results} = await d.prepare('SELECT slug FROM papers').all();
  const have = new Set(results.map((x) => x.slug));
  const max = have.size ? await d.prepare('SELECT MAX(pos) AS m FROM papers').first('m') : -1;
  const now = new Date().toISOString(), rows = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (!p || !/^[a-z0-9-]+$/.test(p.slug || '') || have.has(p.slug)) continue;
    const h = await env.ASSETS.fetch(new Request(origin + '/hub/papers/' + p.slug));
    if (!h.ok) continue;
    rows.push(d.prepare('INSERT OR IGNORE INTO papers (slug, meta, html, pos, updated) VALUES (?, ?, ?, ?, ?)').bind(p.slug, JSON.stringify(p), await h.text(), have.size ? max + 1 + i : i, now));
  }
  if (rows.length) await d.batch(rows);
}

export async function paperList(d, env, origin) {
  await importStatic(d, env, origin);
  const {results} = await d.prepare('SELECT meta FROM papers ORDER BY pos').all();
  return results.map((x) => JSON.parse(x.meta));
}

export async function paperHtml(d, env, origin, slug) {
  await importStatic(d, env, origin);
  return d.prepare('SELECT html FROM papers WHERE slug = ?').bind(slug).first('html');
}

const RESERVED = new Set(['index', 'example', 'papers']); // 정적 파일 이름과 겹치는 slug

export async function savePaper(req, env, origin) {
  const d = await db(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  const b = await req.json().catch(() => null);
  const e = b && b.entry, html = b && b.html;
  if (!e || !/^[a-z0-9-]{1,80}$/.test(e.slug || '') || RESERVED.has(e.slug) || typeof html !== 'string' || !html) return fail('invalid_request_error', '논문 정보가 잘못됐어요.', 400);
  if (html.length > 1.5e6) return fail('invalid_request_error', '페이지가 너무 커요.', 400);
  await importStatic(d, env, origin);
  const min = await d.prepare('SELECT MIN(pos) AS m FROM papers').first('m');
  await d.prepare('INSERT INTO papers (slug, meta, html, pos, updated) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(slug) DO UPDATE SET meta = ?2, html = ?3, pos = ?4, updated = ?5')
    .bind(e.slug, JSON.stringify(e), html, (min == null ? 0 : min) - 1, new Date().toISOString()).run();
  return json(await paperList(d, env, origin));
}

// 논문 페이지는 남이 쓴 웹 글을 바탕으로 만든 HTML이라, 저장된 meta CSP와 별도로 서버가 같은 CSP를 응답 헤더로도 건다.
export function paperCspHeader(origin) {
  return "default-src 'none'; script-src " + origin + "/hub/bot.js; connect-src 'self'; " +
    "style-src 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; font-src https://fonts.gstatic.com https://cdn.jsdelivr.net; " +
    "img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
}

// 논문 페이지 CSP가 허용하는 묻기 봇 주소를 지금 사이트 주소로 맞춘다(예전 페이지는 kywood.github.io로 박혀 있음).
export function fixPaperCsp(html, origin) {
  return html.replace(/script-src https:\/\/[^\s;"']+\/hub\/bot\.js/g, 'script-src ' + origin + '/hub/bot.js');
}

// ---------- 방송국 ----------
// 방송국 PC(제작 프로그램)가 열쇠(HUB_BROADCAST_TOKEN)를 붙여 방송 정보(info)와 제작 기록(run)을 보낸다.
// 화면은 GET으로 예전 정적 파일 두 개(data/broadcasts.json, data/runs.json)를 합친 모양을 받는다. 읽기는 공개.
const BC_DATE = /^\d{4}-\d{2}-\d{2}(-[0-9a-z]{1,10})?$/;
const BC_MAX = 1e6;
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

function okYoutube(u) {
  if (u === '' || u == null) return true;
  try { const x = new URL(u); return x.protocol === 'https:' && ['youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(x.hostname); } catch (e) { return false; }
}
function okPreview(u) {
  if (u === '' || u == null) return true;
  try { const x = new URL(u); return x.protocol === 'https:' && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(x.hostname) && !x.username && !x.password && !x.port; } catch (e) { return false; }
}

// 표가 비어 있을 때 한 번, 저장소에 있던 정적 기록을 옮긴다. 정적 파일은 지우지 않는다(화면의 비상용).
async function importBroadcastStatic(d, env, origin) {
  if (await d.prepare('SELECT 1 AS x FROM broadcast LIMIT 1').first('x')) return;
  const get = async (p) => { const r = await env.ASSETS.fetch(new Request(origin + p)); return r.ok ? r.json().catch(() => null) : null; };
  const bc = await get('/hub/broadcast/data/broadcasts.json'), rs = await get('/hub/broadcast/data/runs.json');
  const info = {}, run = {};
  for (const b of (bc && Array.isArray(bc.broadcasts) ? bc.broadcasts : [])) if (isObj(b) && BC_DATE.test(b.date || '')) info[b.date] = b;
  for (const [k, v] of Object.entries(rs && isObj(rs.runs) ? rs.runs : {})) if (BC_DATE.test(k) && isObj(v)) run[k] = v;
  const now = new Date().toISOString();
  const rows = [...new Set([...Object.keys(info), ...Object.keys(run)])].map((k) =>
    d.prepare('INSERT OR IGNORE INTO broadcast (date, info, run, updated) VALUES (?, ?, ?, ?)').bind(k, info[k] ? JSON.stringify(info[k]) : null, run[k] ? JSON.stringify(run[k]) : null, now));
  if (rows.length) await d.batch(rows);
}

export async function broadcastData(env, origin) {
  const d = await db(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  await importBroadcastStatic(d, env, origin);
  const {results} = await d.prepare('SELECT date, info, run FROM broadcast ORDER BY date DESC LIMIT 100').all();
  // 판(버전): 같은 편을 다시 만들면 판마다 따로 남는다. broadcast 표는 늘 그 편의 최신 판이다.
  const vrows = (await d.prepare('SELECT key, v, info, run, updated FROM broadcast_version ORDER BY key, v').all()).results;
  const vers = {};
  for (const r of vrows) (vers[r.key] ||= []).push({v: r.v, updated: r.updated, info: r.info ? JSON.parse(r.info) : {}, run: r.run ? JSON.parse(r.run) : null});
  const broadcasts = [], runs = {};
  for (const x of results) {
    // date는 저장 키(runs의 키와 같음), day는 방송일, show는 편 이름표(예전 기록은 news)
    const tail = x.date.length > 10 ? x.date.slice(11) : 'news';
    const vs = vers[x.date];
    if (x.info) broadcasts.push({...JSON.parse(x.info), date: x.date, day: x.date.slice(0, 10), show: tail, ...(vs ? {version: vs[vs.length - 1].v, versions: vs} : {version: 1})});
    if (x.run) runs[x.date] = JSON.parse(x.run);
  }
  return json({broadcasts, runs});
}

// 쇼츠: 그 편·판에 딸린 짧은 영상. 방송국은 short로 한 개씩 보내고, 같은 id면 보낸 칸만 덮어쓴다(remove: true면 뺀다).
const SHORT_MAX = 30;
const BC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)?$/;
function badShort(s) {
  if (!isObj(s) || typeof s.id !== 'string' || !/^[0-9a-z-]{1,20}$/.test(s.id)) return 'short.id는 소문자·숫자·- 20자 이하여야 해요.';
  const str = (k, n) => s[k] != null && !(typeof s[k] === 'string' && s[k].length <= n);
  if (str('title', 60)) return 'short.title은 60자 이하 글자여야 해요.';
  if (str('from', 40)) return 'short.from은 40자 이하 글자여야 해요.';
  if (!okYoutube(s.youtube)) return 'short.youtube는 유튜브 https 주소여야 해요.';
  if (s.visibility != null && !['public', 'unlisted', ''].includes(s.visibility)) return 'short.visibility는 public이나 unlisted여야 해요.';
  if (s.seconds != null && !(Number.isFinite(s.seconds) && s.seconds >= 0 && s.seconds <= 600)) return 'short.seconds는 0~600 사이 숫자여야 해요.';
  if (s.status != null && !['planned', 'making', 'done'].includes(s.status)) return 'short.status는 planned·making·done 중 하나여야 해요.';
  for (const k of ['planned', 'posted']) if (s[k] != null && s[k] !== '' && !(typeof s[k] === 'string' && BC_TIME.test(s[k]))) return `short.${k}는 2026-12-18T08:30 같은 시각이어야 해요.`;
  return '';
}
// info(JSON 글자)에 쇼츠 하나를 넣거나 고친 JSON을 돌려준다. 개수가 넘치면 안내 문장을 돌려준다.
function withShort(info, s) {
  const o = info ? JSON.parse(info) : {};
  const list = Array.isArray(o.shorts) ? o.shorts : [];
  const {remove, ...val} = s;
  const i = list.findIndex((x) => x && x.id === s.id);
  if (remove) { if (i >= 0) list.splice(i, 1); }
  else if (i >= 0) list[i] = {...list[i], ...val};
  else if (list.length >= SHORT_MAX) return `쇼츠는 편·판마다 ${SHORT_MAX}개까지예요.`;
  else list.push(val);
  if (list.length) o.shorts = list; else delete o.shorts;
  return JSON.stringify(o);
}

export async function saveBroadcast(req, env, origin) {
  if (!env.HUB_BROADCAST_TOKEN) return fail('hub_setup', '서버에 방송국 열쇠(HUB_BROADCAST_TOKEN)가 아직 없어요.', 503);
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ') || !same(await hmac('hub-bc', auth.slice(7)), await hmac('hub-bc', env.HUB_BROADCAST_TOKEN))) return fail('authentication_error', '방송국 열쇠가 맞지 않아요.', 401);
  const d = await db(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  const text = await req.text();
  if (text.length > BC_MAX) return fail('invalid_request_error', '보낸 내용이 너무 커요 (1MB까지).', 400);
  let b; try { b = JSON.parse(text); } catch (e) { b = null; }
  const bad = (m) => fail('invalid_request_error', m, 400);
  if (!isObj(b) || !BC_DATE.test(b.date || '')) return bad('date는 YYYY-MM-DD 형식이어야 해요.');
  if (b.info == null && b.run == null && b.short === undefined) return bad('info, run, short 중 하나는 있어야 해요.');
  // 하루 여러 편: show(편 이름표, 기본 news)마다 따로 저장한다. 저장 키는 news면 날짜, 아니면 날짜-show(예전 기록과 같은 키).
  if (b.show != null && !(typeof b.show === 'string' && /^[0-9a-z]{1,10}$/.test(b.show))) return bad('show는 소문자·숫자 10자 이하여야 해요 (예: news, gitrank).');
  if (b.show != null && b.date.length > 10) return bad('show를 보낼 때 date는 YYYY-MM-DD만 써요.');
  const key = !b.show || b.show === 'news' ? b.date : b.date + '-' + b.show;
  // version: 숫자(그 판), "new"(서버가 다음 번호를 만들어 응답으로 줌), 없음(최신 판에 덮어쓰기)
  if (b.version != null && b.version !== 'new' && !(Number.isInteger(b.version) && b.version >= 1 && b.version <= 999)) return bad('version은 1~999 사이 정수나 "new"여야 해요.');
  if (b.info != null && !isObj(b.info)) return bad('info는 객체여야 해요.');
  if (b.run != null && !isObj(b.run)) return bad('run은 객체여야 해요.');
  if (b.info) {
    if (!okYoutube(b.info.youtube)) return bad('youtube는 유튜브 https 주소여야 해요.');
    if (!okPreview(b.info.preview)) return bad('preview는 Tailscale Serve https 주소(…ts.net)여야 해요.');
    const studioErr = checkStudioInfo(b.info.studio); // 방송국이 그날 실제로 쓴 앵커 단계·배경
    if (studioErr) return bad(studioErr);
    if (b.info.headlines != null && !(Array.isArray(b.info.headlines) && b.info.headlines.every((h) => typeof h === 'string'))) return bad('headlines는 글자 목록이어야 해요.');
    if (b.info.show_name != null && !(typeof b.info.show_name === 'string' && b.info.show_name.length <= 40)) return bad('show_name은 40자 이하 글자여야 해요.');
    if (b.info.planned != null && b.info.planned !== '' && !(typeof b.info.planned === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2})?$/.test(b.info.planned))) return bad('planned는 2026-12-18T06:00 같은 시각이어야 해요.');
    if (b.info.order != null && !Number.isFinite(b.info.order)) return bad('order는 숫자여야 해요.');
    if (b.info.visibility != null && !['public', 'unlisted', ''].includes(b.info.visibility)) return bad('visibility는 public(공개)이나 unlisted(일부 공개)여야 해요.');
    if (b.info.note != null && !(typeof b.info.note === 'string' && b.info.note.length <= 40)) return bad('note는 40자 이하 글자여야 해요.');
    if (b.info.shorts !== undefined) return bad('쇼츠는 info가 아니라 short로 한 개씩 보내요.');
    // 만든 모델: [{role: 단계, name: 모델}] 12개까지, 보내면 통째로 바뀐다
    if (b.info.models != null && !(Array.isArray(b.info.models) && b.info.models.length <= 12 && b.info.models.every((m) => isObj(m) &&
      typeof m.role === 'string' && m.role.length >= 1 && m.role.length <= 20 && typeof m.name === 'string' && m.name.length >= 1 && m.name.length <= 40))) return bad('models는 {role(20자 이하), name(40자 이하)} 목록 12개까지여야 해요.');
  }
  if (b.short !== undefined) { const m = badShort(b.short); if (m) return bad(m); }
  await importBroadcastStatic(d, env, origin);
  const old = await d.prepare('SELECT info, run FROM broadcast WHERE date = ?').bind(key).first();
  const merge = (o, n) => n ? JSON.stringify({...(o ? JSON.parse(o) : {}), ...n}) : o || null;
  const now = new Date().toISOString();
  const putLatest = (info, run) => d.prepare('INSERT INTO broadcast (date, info, run, updated) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(date) DO UPDATE SET info = ?2, run = ?3, updated = ?4').bind(key, info, run, now);
  const putVer = (v, info, run) => d.prepare('INSERT INTO broadcast_version (key, v, info, run, updated) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(key, v) DO UPDATE SET info = ?3, run = ?4, updated = ?5').bind(key, v, info, run, now);
  const inf = b.info && {...b.info, date: key};
  const vers = (await d.prepare('SELECT v, info, run FROM broadcast_version WHERE key = ? ORDER BY v').bind(key).all()).results;
  const maxV = vers.length ? vers[vers.length - 1].v : 0;
  const isNew = b.version === 'new';
  // 새 판 번호: 지금까지의 마지막 판 + 1 (판 없이 쌓인 기록이 있으면 그것이 1판)
  const v = isNew ? (maxV || (old ? 1 : 0)) + 1 : b.version || maxV;
  if (!v) { // 판을 쓰지 않는 편: 예전처럼 하나에 합친다(조회에서는 1판)
    const info = merge(old && old.info, inf), sh = b.short && withShort(info, b.short);
    if (typeof sh === 'string' && !sh.startsWith('{')) return bad(sh);
    await putLatest(sh || info, merge(old && old.run, b.run)).run();
    return json({ok: true, version: 1});
  }
  if (v > 999) return bad('판이 너무 많아요.');
  const rows = [];
  let top = maxV, base = vers.find((x) => x.v === v);
  if (!vers.length && old) { // 판 없이 쌓여 있던 기록은 1판이 된다
    if (v === 1) base = old;
    else { rows.push(putVer(1, old.info, old.run)); top = 1; }
  }
  if (!base && old && v > top) { // 새 판: 제목·소식 같은 방송 정보는 이어받고, 영상·메모·제작 기록은 새로 시작한다
    const {youtube, preview, note, visibility, shorts, ...keep} = old.info ? JSON.parse(old.info) : {};
    base = {info: JSON.stringify(keep), run: null};
  }
  let info = merge(base && base.info, inf);
  const run = merge(base && base.run, b.run);
  if (b.short) { info = withShort(info, b.short); if (!info.startsWith('{')) return bad(info); }
  rows.push(putVer(v, info, run));
  if (v >= top) rows.push(putLatest(info, run));
  rows.push(d.prepare('DELETE FROM broadcast_version WHERE key = ? AND v <= ?').bind(key, Math.max(v, top) - 10));
  await d.batch(rows);
  return json({ok: true, version: v});
}

// ---------- 공부 진도 ----------
// 강의 페이지의 단계 체크. 사용자 한 명 사이트라 사람 구분 없이 강의(course)·단계(step)마다 체크한 시각만 둔다. 암호 연 기기만.
const STUDY_ID = /^[a-z0-9-]{1,40}$/;

export async function studyProgress(env, course) {
  if (!STUDY_ID.test(course)) return fail('invalid_request_error', '강의 이름이 잘못됐어요.', 400);
  const d = await db(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  const {results} = await d.prepare('SELECT step, done_at FROM study_progress WHERE course = ?').bind(course).all();
  const done = {};
  for (const x of results) done[x.step] = x.done_at;
  return json({done});
}

export async function saveStudy(req, env, course) {
  if (!STUDY_ID.test(course)) return fail('invalid_request_error', '강의 이름이 잘못됐어요.', 400);
  const b = await req.json().catch(() => null);
  if (!isObj(b) || !STUDY_ID.test(b.step || '') || typeof b.done !== 'boolean') return fail('invalid_request_error', '단계 정보가 잘못됐어요.', 400);
  const d = await db(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  if (b.done) await d.prepare('INSERT OR IGNORE INTO study_progress (course, step, done_at) VALUES (?, ?, ?)').bind(course, b.step, new Date().toISOString()).run();
  else await d.prepare('DELETE FROM study_progress WHERE course = ? AND step = ?').bind(course, b.step).run();
  return studyProgress(env, course);
}

// ---------- 일일 보고 읽어주기 (구글 Chirp 3 HD) ----------
// 브라우저가 보고를 짧은 조각(1000자 이하)으로 나눠 하나씩 부른다. 조각마다 구글을 한 번 부르고,
// 받은 mp3(base64)를 그대로 D1에 저장해 같은 글·같은 목소리는 다시 만들지 않는다(서버는 base64를 풀지 않는다).
// 구글은 한 달 100만 자까지 무료라, 한 달 TTS_MONTH_CHARS(기본 80만 자)를 넘으면 더 만들지 않는다.
export const TTS_VOICES = {f1: 'Kore', f2: 'Leda', m1: 'Charon', m2: 'Orus'};
const TTS_MAX = 1000;
const TTS_KEEP_DAYS = 45;
export function ttsLimit(env) { const n = parseInt(env.TTS_MONTH_CHARS, 10); return n > 0 ? n : 800000; }
const kstMonth = () => kstDay().slice(0, 7);
async function sha256(s) { return b64url(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function ttsUsed(d) { return (await d.prepare('SELECT chars FROM tts_usage WHERE month = ?').bind(kstMonth()).first('chars')) || 0; }
async function ttsAdd(d, n) {
  await d.prepare('INSERT INTO tts_usage (month, chars) VALUES (?1, ?2) ON CONFLICT(month) DO UPDATE SET chars = chars + ?2').bind(kstMonth(), n).run();
}

export async function ttsInfo(env) {
  const d = await db(env);
  return json({month: kstMonth(), chars: d ? await ttsUsed(d) : 0, limit: ttsLimit(env), voices: TTS_VOICES, ready: !!env.GOOGLE_TTS_KEY});
}

export async function tts(req, env) {
  const b = await req.json().catch(() => null);
  const text = b && typeof b.text === 'string' ? b.text.trim() : '';
  if (!b || !Object.hasOwn(TTS_VOICES, b.voice)) return fail('invalid_request_error', '없는 목소리예요.', 400);
  if (!text || [...text].length > TTS_MAX) return fail('invalid_request_error', `읽을 글은 1~${TTS_MAX}자여야 해요.`, 400);
  if (!env.GOOGLE_TTS_KEY) return fail('hub_setup', '서버에 구글 음성 키(GOOGLE_TTS_KEY)가 아직 없어요.', 503);
  const d = await db(env);
  if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
  const key = await sha256(b.voice + '\n' + text);
  const hit = await d.prepare('SELECT audio FROM tts_cache WHERE key = ?').bind(key).first('audio');
  if (hit) return json({audio: hit, cached: true});
  const n = [...text].length, lim = ttsLimit(env);
  if (await ttsUsed(d) + n > lim) return fail('hub_budget', `이번 달 AI 목소리 한도(${lim}자)를 다 썼어요. 기기 목소리로 읽어요.`, 429);
  await ttsAdd(d, n); // 먼저 잡아 두고, 실패하면 돌려놓는다
  let r;
  try {
    r = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
      method: 'POST',
      headers: {'content-type': 'application/json', 'x-goog-api-key': env.GOOGLE_TTS_KEY},
      body: JSON.stringify({input: {text}, voice: {languageCode: 'ko-KR', name: 'ko-KR-Chirp3-HD-' + TTS_VOICES[b.voice]}, audioConfig: {audioEncoding: 'MP3'}})
    });
  } catch (e) { await ttsAdd(d, -n); throw e; }
  const out = r.ok ? await r.json().catch(() => null) : null;
  if (!out || typeof out.audioContent !== 'string' || !out.audioContent) {
    await ttsAdd(d, -n);
    if (r.status === 401 || r.status === 403) return fail('hub_setup', '서버에 넣은 구글 음성 키가 맞지 않아요. 키 제한과 API 사용 설정을 확인해 주세요.', 502);
    return fail('api_error', `구글 음성 서버 오류(${r.status})예요. 잠시 뒤 다시 해 주세요.`, 502);
  }
  const old = new Date(Date.now() - TTS_KEEP_DAYS * 86400e3).toISOString();
  await d.batch([
    d.prepare('INSERT OR REPLACE INTO tts_cache (key, audio, created) VALUES (?, ?, ?)').bind(key, out.audioContent, new Date().toISOString()),
    d.prepare('DELETE FROM tts_cache WHERE created < ?').bind(old)
  ]);
  return json({audio: out.audioContent, cached: false});
}
