/* 방송국 "배경·앵커" 목록(12/30). 그림과 항목은 방송국 PC가 원본이고, 이름과 편별 조합은 사이트가 원본이다(12/31).
 * 그림은 studio_asset의 show 'lib'(bg/{배경 id}, outfit/{앵커 id}.{의상 id}).
 * 목록은 studio_conf의 두 줄: 'lib'은 PC가 보낸 것, 'lib-site'는 사이트에서 고친 것 {names, casting}. 읽을 때 사이트 것이 이긴다.
 */
import {json, fail, authed, locked} from './server.js';
import {open, noDb, broadcasterOk, assetPath, LIB, ID} from './studio.js';

const MAX_CATALOG = 100 * 1024, MAX_NAME = 20;
const SITE = 'lib-site';
const NONE = {bg: null, anchor: null, outfit: null};
const SHOWS = {news: NONE, gitrank: NONE, skill: NONE}; // 늘 보이는 편
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => fail('invalid_request_error', m, 400);
const no = (m) => { throw new Error(m); };

// 아는 칸만 골라 담는다(PC 파일 경로 file은 버린다). 틀리면 이유를 던진다.
function clean(b) {
  if (!isObj(b) || b.schema !== 1) no('schema가 1인 목록이어야 해요.');
  if (b.updated != null && !(typeof b.updated === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+([+-]\d{2}:\d{2}|Z)$/.test(b.updated) && !isNaN(Date.parse(b.updated)))) no('updated는 2026-12-30T22:30:00+09:00 같은 시각이어야 해요.');
  const items = (list, what, more) => {
    if (!Array.isArray(list)) no(what + ' 목록이 필요해요.');
    const seen = new Set();
    return list.map((x) => {
      if (!isObj(x) || !ID.test(x.id || '')) no(what + ' id는 소문자·숫자·- 20자 이하여야 해요.');
      if (seen.has(x.id)) no(`${what} id ${x.id}가 겹쳐요.`);
      seen.add(x.id);
      for (const [k, n] of [['name', MAX_NAME], ['desc', 40]]) if (x[k] != null && !(typeof x[k] === 'string' && [...x[k]].length <= n)) no(`${what} ${x.id}의 ${k}은 ${n}자 이하 글자여야 해요.`);
      return {id: x.id, name: x.name || '', desc: x.desc || '', active: x.active !== false, ...more(x)};
    });
  };
  const anchors = items(b.anchors, '앵커', (a) => ({outfits: items(a.outfits, '의상', (o) => ({cutout: o.cutout !== false}))}));
  const outfit = (a, o) => anchors.find((x) => x.id === a)?.outfits.find((x) => x.id === o);
  const backgrounds = items(b.backgrounds, '배경', ({id, with_anchor: w}) => {
    if (w == null) return {with_anchor: null};
    if (!isObj(w) || !outfit(w.anchor, w.outfit)) no(`배경 ${id}의 with_anchor가 목록에 없는 앵커·의상이에요.`);
    return {with_anchor: {anchor: w.anchor, outfit: w.outfit}};
  });
  const cat = {updated: b.updated || null, backgrounds, anchors};
  return {...cat, casting: cleanCasting(b.casting ?? {}, cat)};
}

// 편별 조합을 검사한다. 셋 다 채우거나 셋 다 비우고, 앵커가 함께 찍힌 배경은 그 앵커·의상 그대로. 틀리면 이유를 던진다.
function cleanCasting(casting, {backgrounds, anchors}) {
  if (!isObj(casting)) no('casting의 모양이 틀려요.');
  return Object.fromEntries(Object.entries(casting).map(([k, c]) => {
    if (!ID.test(k) || !isObj(c)) no('casting의 모양이 틀려요.');
    const v = {bg: c.bg ?? null, anchor: c.anchor ?? null, outfit: c.outfit ?? null}, n = Object.values(v).filter((x) => x !== null).length;
    if (!n) return [k, v];
    if (n < 3) no(`casting.${k}는 배경·앵커·의상을 모두 채우거나 모두 비워야 해요.`);
    const g = backgrounds.find((x) => x.id === v.bg), o = anchors.find((x) => x.id === v.anchor)?.outfits.find((x) => x.id === v.outfit), w = g && g.with_anchor;
    if (!g || !o) no(`casting.${k}가 목록에 없는 배경·앵커·의상을 가리켜요.`);
    if (w ? w.anchor !== v.anchor || w.outfit !== v.outfit : !o.cutout) no(`casting.${k}의 앵커·의상은 이 배경에 쓸 수 없어요.`);
    return [k, v];
  }));
}

// 배경과 의상마다 그림 주소(url)를 붙인다. 앵커가 함께 찍힌 의상(cutout false)은 그 배경 그림을 쓴다. 없는 그림은 null.
async function withUrls(d, c) {
  const {results} = await d.prepare('SELECT kind, slot, hash FROM studio_asset WHERE show = ?').bind(LIB).all();
  const have = new Map(results.map((x) => [x.kind + '/' + x.slot, assetPath(LIB, x.kind, x.slot, x.hash)]));
  const missing = [];
  const url = (k) => { if (!have.has(k)) missing.push(k); return have.get(k) || null; };
  const backgrounds = c.backgrounds.map((g) => ({...g, url: url('bg/' + g.id)}));
  const anchors = c.anchors.map((a) => ({...a, outfits: a.outfits.map((o) => ({...o, url: o.cutout ? url(`outfit/${a.id}.${o.id}`)
    : backgrounds.find((g) => g.with_anchor?.anchor === a.id && g.with_anchor.outfit === o.id)?.url || null}))}));
  return {catalog: {...c, backgrounds, anchors}, missing};
}

const readConf = async (d, k) => JSON.parse(await d.prepare('SELECT conf FROM studio_conf WHERE show = ?').bind(k).first('conf') || 'null');
const writeConf = (d, k, v) => d.prepare('INSERT INTO studio_conf (show, conf, updated) VALUES (?1, ?2, ?3) ON CONFLICT(show) DO UPDATE SET conf = ?2, updated = ?3')
  .bind(k, JSON.stringify(v), new Date().toISOString()).run();

// 이름을 붙일 수 있는 것: bg/{배경}, anchor/{앵커}, outfit/{앵커}.{의상}
const nameKeys = (c) => new Set([...c.backgrounds.map((g) => 'bg/' + g.id), ...c.anchors.flatMap((a) => ['anchor/' + a.id, ...a.outfits.map((o) => `outfit/${a.id}.${o.id}`)])]);

// PC가 보낸 목록에 사이트에서 정한 이름·조합을 얹는다
function withSite(c, site) {
  const named = (x, k) => ({...x, name: site.names[k] ?? x.name});
  const casting = {...SHOWS, ...c.casting, ...site.casting};
  for (const k in casting) try { cleanCasting({[k]: casting[k]}, c); } catch (e) { casting[k] = NONE; } // 가리키던 항목이 사라졌다
  return {updated: Date.parse(site.updated) > (Date.parse(c.updated) || 0) ? site.updated : c.updated,
    backgrounds: c.backgrounds.map((g) => named(g, 'bg/' + g.id)),
    anchors: c.anchors.map((a) => ({...named(a, 'anchor/' + a.id), outfits: a.outfits.map((o) => named(o, `outfit/${a.id}.${o.id}`))})), casting};
}
const readSite = async (d) => await readConf(d, SITE) || {names: {}, casting: {}};

// GET /api/broadcast/catalog (공개). 방송국도 제작을 시작할 때 이걸 읽는다.
export async function getCatalog(env) {
  const d = await open(env);
  if (!d) return noDb();
  const c = await readConf(d, LIB);
  return json(c ? (await withUrls(d, withSite(c, await readSite(d)))).catalog : {updated: null, backgrounds: [], anchors: [], casting: {}});
}

// POST /api/broadcast/catalog (기기 암호) {casting: {news: {bg, anchor, outfit}}, names: {"bg/bg01": "서울의 밤"}}. 보낸 것만 바꾼다.
export async function editCatalog(req, env) {
  if (!(await authed(req, env))) return locked();
  const b = await req.json().catch(() => null);
  const d = await open(env);
  if (!d) return noDb();
  const c = await readConf(d, LIB);
  if (!c) return bad('방송국이 보낸 목록이 아직 없어요.');
  const site = await readSite(d);
  try {
    if (!isObj(b) || (b.casting == null && b.names == null)) no('바꿀 casting이나 names가 필요해요.');
    const casting = cleanCasting(b.casting ?? {}, c), shows = {...SHOWS, ...c.casting};
    for (const k in casting) if (!Object.hasOwn(shows, k)) no(`${k}는 없는 편이에요.`);
    if (b.names != null && !isObj(b.names)) no('names의 모양이 틀려요.');
    const keys = nameKeys(c);
    for (const [k, v] of Object.entries(b.names ?? {})) {
      if (!keys.has(k)) no(`${k}는 목록에 없어요.`);
      if (typeof v !== 'string' || [...v.trim()].length > MAX_NAME) no(`이름은 ${MAX_NAME}자 이하 글자여야 해요.`);
      site.names[k] = v.trim();
    }
    Object.assign(site.casting, casting);
  } catch (e) { return bad(e.message); }
  site.updated = new Date().toISOString();
  await writeConf(d, SITE, site);
  return json((await withUrls(d, withSite(c, site))).catalog);
}

// PUT /api/broadcast/catalog (방송국 열쇠만). PC가 보낸 목록을 통째로 바꾸고(사이트에서 고친 것은 그대로), 아직 없는 그림을 missing으로 알려 준다.
export async function putCatalog(req, env) {
  if (!(await broadcasterOk(req, env))) return fail('authentication_error', '방송국 열쇠가 맞지 않아요.', 401);
  const text = await req.text();
  if (text.length > MAX_CATALOG) return bad('목록은 100KB까지예요.');
  let c;
  try { c = JSON.parse(text); } catch (e) { return bad('목록이 JSON이 아니에요.'); }
  try { c = clean(c); } catch (e) { return bad(e.message); }
  const d = await open(env);
  if (!d) return noDb();
  await writeConf(d, LIB, c);
  return json({ok: true, missing: (await withUrls(d, c)).missing});
}
