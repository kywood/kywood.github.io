/* 방송국 "앵커"·"세트" (12/18)
 * - 앵커: 다이어트하는 앵커의 단계 그림(시작 → 목표). 시작 날짜와 기간으로 오늘 단계를 정하고, 단계를 고정할 수도 있다.
 *   같은 앵커라서 시작 날짜·기간·고정은 모든 편이 같이 쓴다(studio_conf의 show '*'). 그림은 편마다(옷·소품이 다름).
 * - 세트: 날씨별 배경 그림. 기본은 서울의 그날 아침(6~9시) 날씨(Open-Meteo)에 맞춰 자동, 수동이면 고른 배경. 자동/수동은 편마다.
 * 그림은 1920×1080 전체 화면(앵커는 투명 배경)이고 D1에 그대로(BLOB) 둔다. 방송국은 GET /api/broadcast/studio로 오늘 쓸 그림 주소를 받는다.
 */
import {json, fail, db, kstDay, authed} from './server.js';

const enc = new TextEncoder();
export const SHOW = /^[0-9a-z]{1,10}$/;
export const DEFAULT_SHOWS = ['news', 'gitrank'];
export const SET_KEYS = ['clear', 'cloudy', 'rain', 'snow'];
export const SET_TEXT = {clear: '맑음', cloudy: '흐림', rain: '비', snow: '눈'};
export const MAX_STAGES = 8;
export const MAX_BYTES = 1.5 * 1024 * 1024; // D1 한 칸은 2MB까지
// 배경·앵커 목록(catalog.js)의 보기용 그림은 편 대신 'lib' 아래에 둔다
export const LIB = 'lib';
export const ID = /^[0-9a-z-]{1,20}$/;
const MAX_LIB_BYTES = 400 * 1024;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SEOUL = {lat: 37.57, lon: 126.98};

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => fail('invalid_request_error', m, 400);

export async function studioTables(d) {
  await d.batch([
    d.prepare('CREATE TABLE IF NOT EXISTS studio_asset (show TEXT NOT NULL, kind TEXT NOT NULL, slot TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, bytes INTEGER NOT NULL, hash TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY (show, kind, slot))'),
    d.prepare('CREATE TABLE IF NOT EXISTS studio_conf (show TEXT PRIMARY KEY, conf TEXT NOT NULL, updated TEXT NOT NULL)'),
    d.prepare('CREATE TABLE IF NOT EXISTS studio_weather (day TEXT PRIMARY KEY, data TEXT NOT NULL, fetched TEXT NOT NULL)')
  ]);
}
export async function open(env) {
  const d = await db(env);
  if (d) await studioTables(d);
  return d;
}
export const noDb = () => fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);

// ---------- 계산 ----------
// 기간 D일을 단계 수 N으로 똑같이 나눈다. e일 지났으면 1 + ⌊e·N/D⌋ (1~N). 시작 전은 1, 기간이 끝나면 N.
export function stageIndex(e, n, days) {
  if (n < 1) return 0;
  if (!(days > 0) || e < 0) return 1;
  return Math.min(n, 1 + Math.floor(e * n / days));
}
// k번째 단계가 시작되는 날(시작일로부터 며칠 뒤)
export const stageFrom = (k, n, days) => Math.ceil((k - 1) * days / n);

const dayNum = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
const addDays = (s, n) => new Date((dayNum(s) + n) * 864e5).toISOString().slice(0, 10);

// WMO 날씨 코드 → 배경 칸
export function weatherKey(code) {
  if (code == null || !Number.isFinite(code)) return 'clear';
  if (code <= 2) return 'clear';                                   // 맑음, 대체로 맑음, 구름 조금
  if (code === 3 || code === 45 || code === 48) return 'cloudy';   // 흐림, 안개
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return 'rain';
  return 'cloudy';
}

// 아침 방송이라 6~9시 네 시간으로 고른다: 눈이 한 시간이라도 있으면 눈, 비가 있으면 비, 흐린 시간이 절반 이상이면 흐림, 아니면 맑음.
export function morningKey(codes) {
  const ks = codes.filter((c) => Number.isFinite(c)).map(weatherKey);
  if (!ks.length) return null;
  if (ks.includes('snow')) return 'snow';
  if (ks.includes('rain')) return 'rain';
  return ks.filter((k) => k === 'cloudy').length * 2 >= ks.length ? 'cloudy' : 'clear';
}
const MORNING = ['06', '07', '08', '09'];

// 서울의 그날 아침 날씨. 그날(한국 날짜)이 되었거나 지난 뒤 받은 값은 DB에 두고 다시 받지 않는다(같은 날 다시 읽어도 같은 배경).
export async function seoulWeather(d, day) {
  const row = await d.prepare('SELECT data FROM studio_weather WHERE day = ?').bind(day).first('data');
  if (row) return JSON.parse(row);
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${SEOUL.lat}&longitude=${SEOUL.lon}` +
    `&hourly=weather_code,temperature_2m&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FSeoul&start_date=${day}&end_date=${day}`;
  try {
    const r = await fetch(u, {headers: {'User-Agent': 'wood-hub'}, signal: AbortSignal.timeout(5000)});
    if (!r.ok) return null;
    const j = await r.json();
    const h = j && j.hourly, dl = (j && j.daily) || {};
    if (!h || !Array.isArray(h.time) || !Array.isArray(h.weather_code)) return null;
    const at = MORNING.map((hh) => h.time.indexOf(`${day}T${hh}:00`)).filter((i) => i >= 0);
    const codes = at.map((i) => h.weather_code[i]);
    const key = morningKey(codes);
    if (!key) return null;
    const temps = at.map((i) => h.temperature_2m?.[i]).filter(Number.isFinite);
    const w = {key, text: SET_TEXT[key], hours: '06-09', codes,
      temp_morning: temps.length ? Math.round(temps.reduce((a, b) => a + b, 0) / temps.length * 10) / 10 : null,
      temp_max: dl.temperature_2m_max?.[0] ?? null, temp_min: dl.temperature_2m_min?.[0] ?? null,
      source: 'open-meteo', fetched: new Date().toISOString()};
    if (day <= kstDay()) await d.prepare('INSERT OR IGNORE INTO studio_weather (day, data, fetched) VALUES (?, ?, ?)').bind(day, JSON.stringify(w), w.fetched).run();
    return w;
  } catch (e) {
    return null;
  }
}

// ---------- 그림 ----------
export function sniff(b) {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}
function okSlot(show, kind, slot) {
  if (show === LIB) {
    if (kind === 'bg') return ID.test(slot);
    const p = slot.split('.');
    return kind === 'outfit' && p.length === 2 && p.every((x) => ID.test(x));
  }
  if (kind === 'anchor') return /^[1-9]$/.test(slot) && +slot <= MAX_STAGES;
  if (kind === 'set') return SET_KEYS.includes(slot);
  return false;
}
export async function sha(bytes) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...h.slice(0, 6)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export const assetPath = (show, kind, slot, hash) => `/api/broadcast/asset/${show}/${kind}/${slot}?v=${hash}`;

// 방송국 열쇠(Bearer HUB_BROADCAST_TOKEN). 서버의 방송 보내기와 같은 비교.
async function hm(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
export async function broadcasterOk(req, env) {
  const auth = req.headers.get('authorization') || '';
  if (!env.HUB_BROADCAST_TOKEN || !auth.startsWith('Bearer ')) return false;
  const a = await hm('hub-bc', auth.slice(7)), b = await hm('hub-bc', env.HUB_BROADCAST_TOKEN);
  let x = 0; for (let i = 0; i < a.length; i++) x |= a[i] ^ b[i];
  return x === 0;
}

// rest = "news/anchor/3"
function parseAsset(rest) {
  const [show, kind, slot, extra] = rest.split('/');
  if (extra != null || !SHOW.test(show || '') || !okSlot(show, kind, slot || '')) return null;
  return {show, kind, slot};
}

export async function getAsset(req, env, rest) {
  const a = parseAsset(rest);
  if (!a) return fail('not_found_error', '없는 그림이에요.', 404);
  const url = new URL(req.url), v = url.searchParams.get('v');
  const cache = typeof caches !== 'undefined' && v ? caches.default : null;
  if (cache) { const hit = await cache.match(req.url); if (hit) return hit; }
  const d = await open(env);
  if (!d) return noDb();
  const row = await d.prepare('SELECT mime, data, hash FROM studio_asset WHERE show = ? AND kind = ? AND slot = ?').bind(a.show, a.kind, a.slot).first();
  if (!row) return fail('not_found_error', '아직 올린 그림이 없어요.', 404);
  const fresh = v === row.hash;
  const res = new Response(new Uint8Array(row.data), {headers: {
    'content-type': row.mime, 'x-content-type-options': 'nosniff', etag: '"' + row.hash + '"',
    'cache-control': fresh ? 'public, max-age=31536000, immutable' : 'public, max-age=60'}});
  if (cache && fresh) await cache.put(req.url, res.clone());
  return res;
}

export async function putAsset(req, env, rest) {
  const a = parseAsset(rest);
  // 목록 그림(lib)은 방송국만 고친다
  if (!(await broadcasterOk(req, env)) && (a?.show === LIB || !(await authed(req, env)))) return fail('authentication_error', '방송국 열쇠나 이 기기 암호가 필요해요.', 401);
  if (!a) return bad('주소는 /api/broadcast/asset/{show}/anchor/{1~8} 또는 /set/{clear|cloudy|rain|snow}, 목록 그림은 lib/bg/{배경} 또는 lib/outfit/{앵커}.{의상} 이어야 해요.');
  const d = await open(env);
  if (!d) return noDb();
  if (req.method === 'DELETE') {
    await d.prepare('DELETE FROM studio_asset WHERE show = ? AND kind = ? AND slot = ?').bind(a.show, a.kind, a.slot).run();
    return json({ok: true});
  }
  const max = a.show === LIB ? MAX_LIB_BYTES : MAX_BYTES, tooBig = `그림은 ${a.show === LIB ? '400KB' : '1.5MB'}까지예요.`;
  if (+(req.headers.get('content-length') || 0) > max) return bad(tooBig);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) return bad('그림 파일을 본문에 그대로 보내 주세요.');
  if (bytes.length > max) return bad(tooBig);
  const mime = sniff(bytes);
  if (!mime) return bad('PNG, JPEG, WebP 그림만 받아요.');
  const hash = await sha(bytes), now = new Date().toISOString();
  await d.prepare('INSERT INTO studio_asset (show, kind, slot, mime, data, bytes, hash, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ' +
    'ON CONFLICT(show, kind, slot) DO UPDATE SET mime = ?4, data = ?5, bytes = ?6, hash = ?7, updated = ?8')
    .bind(a.show, a.kind, a.slot, mime, bytes, bytes.length, hash, now).run();
  return json({ok: true, url: assetPath(a.show, a.kind, a.slot, hash), bytes: bytes.length, mime});
}

// ---------- 설정 ----------
// conf: 공용('*') {start, period_days, period_unit, lock}, 편마다 {set_mode, set_pick}
async function confs(d) {
  const {results} = await d.prepare('SELECT show, conf FROM studio_conf').all();
  const out = {}; for (const r of results) out[r.show] = JSON.parse(r.conf);
  return out;
}

// 오늘 단계는 모든 편이 같다. 단계 수 n = 어느 편이든 올린 가장 큰 단계 번호.
function todayStage(common, n, day) {
  if (!n) return {stage: null, locked: null, e: null};
  const e = common.start ? dayNum(day) - dayNum(common.start) : null;
  const locked = common.lock && common.lock <= n ? common.lock : null;
  return {stage: locked || stageIndex(e ?? 0, n, common.period_days || 0), locked, e};
}

function showView(show, conf, common, n, assets, day, weather, origin) {
  const abs = (x) => origin + assetPath(show, x.kind, x.slot, x.hash);
  const an = assets.filter((x) => x.kind === 'anchor').sort((p, q) => +p.slot - +q.slot);
  const days = common.period_days || 0;
  const t = todayStage(common, n, day);
  // 이 편에 그 단계 그림이 없으면 바로 아래 단계 그림(그것도 없으면 가장 작은 단계)
  const pickA = t.stage ? [...an].reverse().find((x) => +x.slot <= t.stage) || an[0] : null;
  const anchor = {
    stage: t.stage, stages: n, locked: t.locked, used_stage: pickA ? +pickA.slot : null,
    start: common.start || null, period_days: days || null, period_unit: common.period_unit || 'day', day: t.e,
    url: pickA ? abs(pickA) : null,
    all: Array.from({length: n}, (_, i) => {
      const x = an.find((a) => +a.slot === i + 1);
      return {stage: i + 1, url: x ? abs(x) : null, from: common.start && days ? addDays(common.start, stageFrom(i + 1, n, days)) : null, bytes: x?.bytes ?? null, updated: x?.updated ?? null};
    })
  };
  const sets = assets.filter((x) => x.kind === 'set');
  const has = (k) => sets.find((x) => x.slot === k);
  const mode = conf.set_mode === 'manual' ? 'manual' : 'auto';
  const want = mode === 'manual' && conf.set_pick ? conf.set_pick : (weather ? weather.key : 'clear');
  const use = has(want) ? want : has('clear') ? 'clear' : null;
  const set = {
    mode, pick: conf.set_pick || null, key: use, wanted: want, weather,
    url: use ? abs(has(use)) : null,
    all: SET_KEYS.map((k) => ({key: k, text: SET_TEXT[k], url: has(k) ? abs(has(k)) : null, bytes: has(k)?.bytes ?? null, updated: has(k)?.updated ?? null}))
  };
  return {show, date: day, anchor, set};
}

// GET /api/broadcast/studio?show=news&date=YYYY-MM-DD (공개). show를 빼면 모든 편을 shows로.
export async function studioData(req, env) {
  const url = new URL(req.url);
  const show = url.searchParams.get('show'), day = url.searchParams.get('date') || kstDay();
  if (show != null && !SHOW.test(show)) return bad('show는 소문자·숫자 10자 이하여야 해요.');
  if (!DAY.test(day)) return bad('date는 YYYY-MM-DD 형식이어야 해요.');
  const d = await open(env);
  if (!d) return noDb();
  const cs = await confs(d);
  const {results} = await d.prepare('SELECT show, kind, slot, bytes, hash, updated FROM studio_asset').all();
  const weather = await seoulWeather(d, day);
  const n = Math.max(0, ...results.filter((x) => x.kind === 'anchor').map((x) => +x.slot));
  const one = (s) => showView(s, cs[s] || {}, cs['*'] || {}, n, results.filter((x) => x.show === s), day, weather, url.origin);
  if (show) return json(one(show));
  const names = [...new Set([...DEFAULT_SHOWS, ...Object.keys(cs).filter((k) => k !== '*'), ...results.map((x) => x.show)])].filter((k) => k !== LIB && SHOW.test(k));
  return json({date: day, weather, shows: names.map(one)});
}

// POST /api/broadcast/studio (기기 암호) {show, start, period: {n, unit}, lock, set_mode, set_pick}. 보낸 칸만 바꾼다.
// start·period·lock은 모든 편 공용, set_mode·set_pick은 그 편만.
export async function saveStudio(req, env) {
  if (!(await authed(req, env))) return fail('hub_locked', '이 기기에서 암호를 한 번 넣어 주세요.', 401);
  const b = await req.json().catch(() => null);
  if (!isObj(b) || !SHOW.test(b.show || '') || b.show === LIB) return bad('show가 필요해요.');
  const d = await open(env);
  if (!d) return noDb();
  const get = async (k) => { const r = await d.prepare('SELECT conf FROM studio_conf WHERE show = ?').bind(k).first('conf'); return r ? JSON.parse(r) : {}; };
  const c = await get('*'), mine = await get(b.show);
  if ('start' in b) {
    if (b.start !== null && !(typeof b.start === 'string' && DAY.test(b.start))) return bad('시작 날짜는 YYYY-MM-DD여야 해요.');
    c.start = b.start;
  }
  if ('period' in b) {
    const p = b.period;
    if (!isObj(p) || !Number.isInteger(p.n) || p.n < 1 || !['day', 'week'].includes(p.unit)) return bad('기간은 1 이상의 정수와 일(day)·주(week)여야 해요.');
    const days = p.unit === 'week' ? p.n * 7 : p.n;
    if (days > 3660) return bad('기간은 10년까지예요.');
    c.period_days = days; c.period_unit = p.unit;
  }
  if ('lock' in b) {
    if (b.lock !== null && !(Number.isInteger(b.lock) && b.lock >= 1 && b.lock <= MAX_STAGES)) return bad('고정할 단계는 1~8이거나 null이어야 해요.');
    c.lock = b.lock;
  }
  if ('set_mode' in b) {
    if (!['auto', 'manual'].includes(b.set_mode)) return bad('set_mode는 auto나 manual이어야 해요.');
    mine.set_mode = b.set_mode;
  }
  if ('set_pick' in b) {
    if (b.set_pick !== null && !SET_KEYS.includes(b.set_pick)) return bad('배경은 clear, cloudy, rain, snow 중 하나여야 해요.');
    mine.set_pick = b.set_pick;
  }
  const put = (k, v) => d.prepare('INSERT INTO studio_conf (show, conf, updated) VALUES (?1, ?2, ?3) ON CONFLICT(show) DO UPDATE SET conf = ?2, updated = ?3')
    .bind(k, JSON.stringify(v), new Date().toISOString());
  await d.batch([put('*', c), put(b.show, mine)]);
  return studioData(new Request(new URL('/api/broadcast/studio?show=' + b.show, req.url)), env);
}

// 방송국이 "오늘 실제로 쓴 것"을 info.studio로 알린다. 틀리면 이유, 맞으면 null.
export function checkStudioInfo(s) {
  if (s == null) return null;
  if (!isObj(s)) return 'studio는 객체여야 해요 (예: {"anchor": 3, "set": "rain"}).';
  if (s.anchor != null && !(Number.isInteger(s.anchor) && s.anchor >= 1 && s.anchor <= MAX_STAGES)) return 'studio.anchor는 1~8 단계 번호여야 해요.';
  if (s.set != null && !SET_KEYS.includes(s.set)) return 'studio.set은 clear, cloudy, rain, snow 중 하나여야 해요.';
  if (s.weather != null && !(typeof s.weather === 'string' && s.weather.length <= 10)) return 'studio.weather는 10자 이하 글자여야 해요.';
  if (s.from != null && !['server', 'saved', 'default'].includes(s.from)) return 'studio.from은 server, saved, default 중 하나여야 해요.';
  return null;
}
