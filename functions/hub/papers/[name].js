import {db, paperList, paperHtml, fixPaperCsp, paperCspHeader, json} from '../../../lib/server.js';

// /hub/papers/<slug>(.html) 와 index.json 을 DB에서 내준다. DB에 없거나, DB가 아직 없거나, DB가 오류를 내면 저장소의 정적 파일로 넘긴다.
export async function onRequestGet(ctx) {
  const {request: req, env, params} = ctx;
  const origin = new URL(req.url).origin;
  const name = String(params.name || '');
  const m = name.match(/^([a-z0-9-]+)(\.html)?$/);
  const isPaper = !!m && m[1] !== 'index' && m[1] !== 'example';
  try {
    const d = await db(env);
    if (d && name === 'index.json') return json(await paperList(d, env, origin));
    if (d && isPaper) {
      const html = await paperHtml(d, env, origin, m[1]);
      if (html) return new Response(fixPaperCsp(html, origin), {headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': paperCspHeader(origin), 'x-content-type-options': 'nosniff'}});
    }
  } catch (e) { /* 정적 파일로 */ }
  const r = await ctx.next();
  if (isPaper && (r.headers.get('content-type') || '').includes('text/html')) {
    const h = new Headers(r.headers);
    h.set('content-security-policy', paperCspHeader(origin));
    return new Response(fixPaperCsp(await r.text(), origin), {status: r.status, headers: h});
  }
  return r;
}
