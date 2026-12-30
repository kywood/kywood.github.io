/* 방송국 "배경·앵커" 목록(12/30). 원본은 방송국 PC의 catalog.json이고, 여기에는 보기용 사본만 둔다(사이트에서는 고치지 않는다).
 * 그림은 studio_asset의 show 'lib'(bg/{배경 id}, outfit/{앵커 id}.{의상 id}), 목록은 studio_conf의 show 'lib' 한 줄.
 */
import {json, fail} from './server.js';
import {open, noDb, broadcasterOk, assetPath, LIB, ID} from './studio.js';

const MAX_CATALOG = 100 * 1024;
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => fail('invalid_request_error', m, 400);

// 아는 칸만 골라 담는다(PC 파일 경로 file은 버린다). 틀리면 이유를 던진다.
function clean(b) {
  const no = (m) => { throw new Error(m); };
  if (!isObj(b) || b.schema !== 1) no('schema가 1인 목록이어야 해요.');
  if (b.updated != null && !(typeof b.updated === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+([+-]\d{2}:\d{2}|Z)$/.test(b.updated) && !isNaN(Date.parse(b.updated)))) no('updated는 2026-12-30T22:30:00+09:00 같은 시각이어야 해요.');
  const items = (list, what, more) => {
    if (!Array.isArray(list)) no(what + ' 목록이 필요해요.');
    const seen = new Set();
    return list.map((x) => {
      if (!isObj(x) || !ID.test(x.id || '')) no(what + ' id는 소문자·숫자·- 20자 이하여야 해요.');
      if (seen.has(x.id)) no(`${what} id ${x.id}가 겹쳐요.`);
      seen.add(x.id);
      for (const [k, n] of [['name', 20], ['desc', 40]]) if (x[k] != null && !(typeof x[k] === 'string' && [...x[k]].length <= n)) no(`${what} ${x.id}의 ${k}은 ${n}자 이하 글자여야 해요.`);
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
  if (!isObj(b.casting)) no('casting이 필요해요.');
  const casting = Object.fromEntries(Object.entries(b.casting).map(([k, c]) => {
    if (!ID.test(k) || !isObj(c)) no('casting의 모양이 틀려요.');
    const v = {bg: c.bg ?? null, anchor: c.anchor ?? null, outfit: c.outfit ?? null}, n = Object.values(v).filter((x) => x !== null).length;
    if (!n) return [k, v];
    if (n < 3) no(`casting.${k}는 배경·앵커·의상을 모두 채우거나 모두 비워야 해요.`);
    const g = backgrounds.find((x) => x.id === v.bg), o = outfit(v.anchor, v.outfit), w = g && g.with_anchor;
    if (!g || !o) no(`casting.${k}가 목록에 없는 배경·앵커·의상을 가리켜요.`);
    if (w ? w.anchor !== v.anchor || w.outfit !== v.outfit : !o.cutout) no(`casting.${k}의 앵커·의상은 이 배경에 쓸 수 없어요.`);
    return [k, v];
  }));
  return {updated: b.updated || null, backgrounds, anchors, casting};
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

// GET /api/broadcast/catalog (공개)
export async function getCatalog(env) {
  const d = await open(env);
  if (!d) return noDb();
  const row = await d.prepare('SELECT conf FROM studio_conf WHERE show = ?').bind(LIB).first('conf');
  return json(row ? (await withUrls(d, JSON.parse(row))).catalog : {updated: null, backgrounds: [], anchors: [], casting: {}});
}

// PUT /api/broadcast/catalog (방송국 열쇠만). 통째로 바꾸고, 아직 없는 그림을 missing으로 알려 준다.
export async function putCatalog(req, env) {
  if (!(await broadcasterOk(req, env))) return fail('authentication_error', '방송국 열쇠가 맞지 않아요.', 401);
  const text = await req.text();
  if (text.length > MAX_CATALOG) return bad('목록은 100KB까지예요.');
  let c;
  try { c = JSON.parse(text); } catch (e) { return bad('목록이 JSON이 아니에요.'); }
  try { c = clean(c); } catch (e) { return bad(e.message); }
  const d = await open(env);
  if (!d) return noDb();
  await d.prepare('INSERT INTO studio_conf (show, conf, updated) VALUES (?1, ?2, ?3) ON CONFLICT(show) DO UPDATE SET conf = ?2, updated = ?3')
    .bind(LIB, JSON.stringify(c), new Date().toISOString()).run();
  return json({ok: true, missing: (await withUrls(d, c)).missing});
}
