/* 기사 한 건 공유 페이지: 일일 보고 마크다운에서 기사 하나를 찾아, 받는 사람이 볼 HTML로 만든다.
 * 항목 나누는 규칙은 화면(hub/daily/index.html 의 renderMarkdown, structureItems)과 같아야 한다.
 */
import '../hub/daily/share.js';
import {dailyGet} from './daily.js';

const {idOf} = globalThis.dailyShare;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (s) => s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim();
const hasLink = (s) => /https?:\/\/[^\s<]/.test(s);
const link = (u, t) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`;
function inline(s) {
  return esc(s)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (m, t, u) => link(u, t))
    .replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, (m, p, u) => p + link(u, u))
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

// [{cat, section, title, paras, links}] — title은 글자만, paras는 마크다운 그대로
export function parseItems(md) {
  const items = [];
  let cat = 0, section = '', type = '', group = [], open = null;
  const endList = () => { type = ''; };
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    let m;
    if (!line) { endList(); continue; }
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
      endList(); open = null;
      if (m[1].length === 2) {
        const n = m[2].match(/^\[(\d{1,2})\]\s*(.*)$/);
        cat = n ? +n[1] : 0;
        section = n ? plain(n[2]).replace(/\s*\(.*$/, '') : '';
      }
      continue;
    }
    if (/^---+$/.test(line) || /^\|.*\|$/.test(line)) { endList(); open = null; continue; }
    if ((m = line.match(/^([-*]|\d+[.)])\s+(.*)$/))) {
      const t = /^\d/.test(m[1]) ? 'ol' : 'ul';
      if (t !== type) { type = t; group = []; }
      const it = {cat, section, title: '', paras: [], links: []};
      if (hasLink(m[2])) it.title = plain(m[2]);
      else {
        const p = m[2].split(/\s+—\s+/);
        it.title = plain(p[0]).replace(/^\*\*|\*\*$/g, '');
        if (p.length > 1) it.paras.push(p.slice(1).join(' — ').replace(/\*\*$/, ''));
      }
      it.linked = hasLink(m[2]);
      group.push(it);
      if (cat) items.push(it);
      // 뒤따르는 문단은 혼자 있는 항목에만 붙는다
      open = group.length === 1 ? it : null;
      continue;
    }
    endList();
    if (!open) continue;
    if (/^(출처|신규|로컬|기준|※|ui-doctor|전체 랭킹)/.test(plain(line))) { open = null; continue; }
    if (/^https?:\/\/\S+$/.test(line)) open.links.push(line);
    else open.paras.push(line);
  }
  for (const it of items) {
    if (!it.links.length && !it.linked && !it.paras.some(hasLink) && /^[\w.-]+\/[\w.-]+$/.test(it.title)) it.links.push('https://github.com/' + it.title);
    delete it.linked;
  }
  return items;
}

async function reportMd(env, origin, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  try {
    const r = await dailyGet(env, origin, date);
    if (r.ok) return (await r.json()).markdown;
    if (r.status === 404) return null;
  } catch (e) { /* DB 오류면 저장소 파일로 */ }
  const f = await env.ASSETS.fetch(new Request(origin + '/hub/daily/reports/' + date + '.md'));
  return f.ok ? f.text() : null;
}

const CSS = `:root{--bg:#e9edf3;--card:#f8fafc;--text:#172033;--muted:#5a6680;--line:#cdd5e2;--accent:#e8871e;--accent-ink:#a4520a;--link:#2a52c4}
@media(prefers-color-scheme:dark){:root{--bg:#0f1626;--card:#151f34;--text:#e8ecf4;--muted:#95a2bc;--line:#29374f;--accent:#ffae3d;--accent-ink:#ffbd63;--link:#96b4ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:"IBM Plex Sans KR",-apple-system,BlinkMacSystemFont,"Segoe UI","Malgun Gothic",sans-serif;font-size:17px;line-height:1.8;word-break:keep-all;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
main{max-width:760px;margin:0 auto;padding:20px 18px 56px}.site{font-size:16px;font-weight:600;margin:0 2px 14px}
article{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:26px 28px 30px}
.when{margin:0;padding-bottom:14px;border-bottom:1px solid var(--line);font-size:16px;font-weight:600}.when span{color:var(--accent-ink);margin-left:10px}
h1{font-size:27px;line-height:1.42;font-weight:700;letter-spacing:-.02em;margin:24px 0 0}article p{margin:18px 0 0}article .when{margin:0}
.why{border-left:3px solid var(--accent);padding-left:14px}.src{font-size:15px;line-height:1.6}a{color:var(--link)}.src a{text-decoration:none}a:hover{text-decoration:underline}a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(max-width:520px){main{padding:14px 14px 44px}article{padding:20px 18px 24px;border-radius:16px}h1{font-size:23px;margin-top:20px}}`;

function html(status, head, body) {
  return new Response(`<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
${head}
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+KR:wght@400;600;700&display=swap">
<style>${CSS}</style></head>
<body><main><p class="site">일일 보고</p><article>${body}</article></main></body></html>`, {status, headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  }});
}

export async function sharePage(env, origin, parts) {
  const [date = '', id = ''] = parts;
  const md = parts.length === 2 ? await reportMd(env, origin, date) : null;
  const it = md && parseItems(md).find((x) => idOf(x.cat, x.title) === id);
  if (!it) return html(404, '<title>기사를 찾지 못했어요</title>', '<h1>기사를 찾지 못했어요</h1><p>주소가 잘렸거나, 보고가 고쳐지면서 기사 제목이 바뀌었을 수 있어요. 보낸 사람에게 다시 받아 주세요.</p>');

  const why = (p) => /^(왜 중요한가|왜 화제인가|이점)\s*:/.test(plain(p));
  let desc = (it.paras.filter((p) => !why(p)).map(plain).join(' ') || it.paras.map(plain).join(' ') || it.section).replace(/\s+/g, ' ');
  if (desc.length > 120) desc = desc.slice(0, 119).trim() + '…';
  const [, mo, d] = date.split('-').map(Number);
  const og = (k, v) => `<meta property="og:${k}" content="${esc(v)}">`;
  const head = [`<title>${esc(it.title)}</title>`, `<meta name="description" content="${esc(desc)}">`,
    og('type', 'article'), og('site_name', '일일 보고'), og('title', it.title), og('description', desc), og('url', `${origin}/hub/daily/s/${date}/${id}`),
    og('image', origin + '/hub/daily/og.png'), og('image:width', '1200'), og('image:height', '630'), '<meta name="twitter:card" content="summary_large_image">'].join('\n');
  return html(200, head, `<p class="when">${mo}월 ${d}일<span>${esc(it.section)}</span></p><h1>${esc(it.title)}</h1>` +
    it.paras.map((p) => `<p${why(p) ? ' class="why"' : ''}>${inline(p)}</p>`).join('') +
    it.links.map((u) => `<p class="src">${inline(u)}</p>`).join(''));
}
