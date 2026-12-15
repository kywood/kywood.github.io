import {db, paperList, paperHtml, fixPaperCsp, json} from '../../../lib/server.js';

// /hub/papers/<slug>(.html) 와 index.json 을 DB에서 내준다. DB에 없거나 DB가 아직 없으면 저장소의 정적 파일로 넘긴다.
export async function onRequestGet(ctx) {
  const {request: req, env, params} = ctx;
  const origin = new URL(req.url).origin;
  const name = String(params.name || '');
  const d = await db(env).catch(() => null);
  if (d && name === 'index.json') return json(await paperList(d, env, origin));
  const m = name.match(/^([a-z0-9-]+)(\.html)?$/);
  if (d && m && m[1] !== 'index' && m[1] !== 'example') {
    const html = await paperHtml(d, env, origin, m[1]);
    if (html) return new Response(fixPaperCsp(html, origin), {headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache'}});
  }
  const r = await ctx.next();
  if (m && (r.headers.get('content-type') || '').includes('text/html')) {
    return new Response(fixPaperCsp(await r.text(), origin), {status: r.status, headers: r.headers});
  }
  return r;
}
