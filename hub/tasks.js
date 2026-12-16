/* 상황판 "할 일" 화면 (보기 전용). 목록은 비서 에이전트가 /api/todos 로 관리하고, 여기서는 기기 암호로 읽기만 한다. */
(() => {
  const CSS = `
.tk-top{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap;margin:0 0 20px}
.tk-top h1{font-size:clamp(26px,3.6vw,38px);line-height:1.15;font-weight:800;letter-spacing:-.02em;margin:0}
.tk-top p{margin:0;color:var(--muted)}.tk-top b{color:var(--ink)}.tk-top .late{color:var(--bad);font-weight:700}
.tk-bar{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.tk-chip{min-height:36px;padding:0 14px;border-radius:999px;border:1px solid var(--line);background:none;font-weight:600;font-size:14px;cursor:pointer;color:var(--muted)}
.tk-chip[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.tk-bar .sp{flex:1}.tk-who{font-size:14px;color:var(--muted)}
.tk-g{margin-top:26px}.tk-g h2{font-size:15px;font-weight:800;margin:0 0 6px;display:flex;gap:8px;align-items:baseline}
.tk-g h2 small{font-weight:600;color:var(--muted);font-size:13px}.tk-g.late h2{color:var(--bad)}
.tk-list{border-top:1px solid var(--line)}
.tk-it{display:grid;grid-template-columns:4px 44px minmax(0,1fr) auto;align-items:center;gap:0 10px;padding:8px 8px 8px 0;border:0;border-bottom:1px solid var(--line);background:none;width:100%;text-align:left;cursor:pointer}
.tk-it:hover,.tk-it[aria-expanded=true]{background:var(--zone)}
.tk-pri{align-self:stretch;border-radius:2px}.tk-pri.high{background:var(--bad)}
.tk-ck{width:44px;height:44px;display:grid;place-items:center}
.tk-ck i{width:22px;height:22px;border-radius:50%;border:2px solid var(--muted);display:block;position:relative}
.tk-ck.doing i{border-color:var(--s-wait);background:conic-gradient(var(--s-wait) 0 50%,transparent 50%)}
.tk-ck.done i{border-color:var(--s-done);background:var(--s-done)}
.tk-ck.done i::after{content:"";position:absolute;left:6px;top:2px;width:5px;height:10px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
.tk-t{font-weight:600;overflow-wrap:anywhere}.tk-it.low .tk-t{color:var(--muted);font-weight:500}
.tk-it.done .tk-t{text-decoration:line-through;color:var(--muted)}
.tk-meta{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px;font-size:13px;color:var(--muted);align-items:center}
.tk-tag{background:var(--zone);padding:0 8px;border-radius:6px}
.tk-due{white-space:nowrap;font-size:14px;color:var(--muted)}.tk-due.late{color:var(--bad);font-weight:700}.tk-due.today{color:var(--ink);font-weight:700}
.tk-det{margin:6px 0 4px 58px;padding:12px 16px;background:var(--zone);border-radius:12px;font-size:14px}
.tk-det p{margin:0 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}
.tk-det ol{margin:0;padding:8px 0 0;list-style:none;border-top:1px solid var(--line);color:var(--muted);font-size:13px}
.tk-det li{margin:2px 0}.tk-det time{color:var(--ink);margin-right:6px}
.tk-more{background:none;border:0;color:var(--brand);font-weight:600;min-height:44px;cursor:pointer;padding:0}
.tk-empty{color:var(--muted);margin-top:24px}
@media(max-width:640px){.tk-it{grid-template-columns:4px 44px minmax(0,1fr)}.tk-due{grid-column:3;margin-top:2px}.tk-det{margin-left:0}.tk-who{flex-basis:100%;margin-top:4px}}`;
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) k === 'class' ? (e.className = v) : e.setAttribute(k, v === true ? '' : v);
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
    return e;
  };
  const kst = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString();
  const today = () => kst(new Date().toISOString()).slice(0, 10);
  const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
  const WD = '일월화수목금토';
  const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
  const FIELD = {title: '제목', note: '메모', status: '상태', priority: '우선순위', due: '마감일', tags: '꼬리표'};
  const WORD = {open: '할 일', doing: '하는 중', done: '끝남', high: '높음', normal: '보통', low: '낮음'};
  const ACT = {add: '추가함', complete: '끝남으로 표시', reopen: '다시 열음', delete: '지움', restore: '되살림'};
  const say = (v) => v == null || v === '' ? '없음' : Array.isArray(v) ? (v.join(', ') || '없음') : (WORD[v] || (/^\d{4}-\d{2}-\d{2}/.test(v) ? md(v) + (v.length > 10 ? ' ' + v.slice(11) : '') : v));

  let tag = '', showDone = false, open = '', data = null, cache = {};

  async function get(path, o) {
    const r = await fetch('/api/todos' + path, {headers: {accept: 'application/json'}});
    const j = await r.json().catch(() => null);
    if (r.status === 401 && j && j.error && j.error.type === 'hub_locked' && (await o.unlock())) return get(path, o);
    if (!r.ok) throw new Error((j && j.error && j.error.message) || 'HTTP ' + r.status);
    return j;
  }

  function dueLabel(t, td) {
    if (!t.due) return null;
    const d = t.due.slice(0, 10), time = t.due.length > 10 ? ' ' + t.due.slice(11) : '';
    const now = kst(new Date().toISOString()).slice(0, 16);
    const late = t.status !== 'done' && (t.due.length > 10 ? t.due < now : d < td);
    let txt = d === td ? '오늘' + time : d === addDays(td, -1) ? `${md(d)} (어제)` : `${md(d)} (${WD[new Date(d + 'T00:00:00Z').getUTCDay()]})${time}`;
    return el('span', {class: 'tk-due' + (late ? ' late' : d === td ? ' today' : '')}, txt);
  }

  function row(t, td, o) {
    const b = el('button', {class: `tk-it ${t.status} ${t.priority}`, type: 'button', 'aria-expanded': open === t.id ? 'true' : 'false'},
      el('span', {class: 'tk-pri ' + t.priority, 'aria-hidden': 'true'}),
      el('span', {class: 'tk-ck ' + t.status, title: WORD[t.status], 'aria-label': WORD[t.status]}, el('i')),
      el('span', {}, el('span', {class: 'tk-t'}, t.title),
        (t.tags.length || t.status === 'doing' || t.note) ? el('span', {class: 'tk-meta'}, t.tags.map((x) => el('span', {class: 'tk-tag'}, x)),
          t.status === 'doing' && '하는 중', t.note && el('span', {}, t.note.split('\n')[0].slice(0, 60))) : null),
      t.status === 'done' && t.done_at ? el('span', {class: 'tk-due'}, kst(t.done_at).slice(11, 16)) : dueLabel(t, td));
    b.onclick = () => { open = open === t.id ? '' : t.id; draw(o); };
    const out = [b];
    if (open === t.id) {
      const det = el('div', {class: 'tk-det'}, t.note ? el('p', {}, t.note) : null, el('ol', {}, el('li', {}, '기록 불러오는 중')));
      out.push(det);
      (cache[t.id] ? Promise.resolve(cache[t.id]) : get('/' + encodeURIComponent(t.id), o)).then((full) => {
        cache[t.id] = full;
        det.querySelector('ol').replaceChildren(...full.log.map((l) => {
          const ch = l.changes ? Object.entries(l.changes).map(([k, [a, z]]) => `${FIELD[k] || k} ${say(a)} → ${say(z)}`).join(', ') + ' 바꿈' : '';
          return el('li', {}, el('time', {}, kst(l.at).slice(5, 16).replace('-', '/').replace('T', ' ')), `${l.who}: ${ACT[l.action] || ch}`);
        }));
      }).catch((e) => det.querySelector('ol').replaceChildren(el('li', {}, e.message)));
    }
    return out;
  }

  function group(title, list, td, o, cls) {
    if (!list.length) return null;
    return el('section', {class: 'tk-g ' + (cls || '')}, el('h2', {}, title, el('small', {}, list.length)), el('div', {class: 'tk-list'}, list.flatMap((t) => row(t, td, o))));
  }

  function draw(o) {
    const root = o.root, td = today();
    if (!data) return;
    const all = data.todos.filter((t) => !tag || t.tags.includes(tag));
    const live = all.filter((t) => t.status !== 'done');
    const doneAll = all.filter((t) => t.status === 'done');
    const doneToday = doneAll.filter((t) => t.done_at && kst(t.done_at).slice(0, 10) === td);
    const day = (t) => t.due && t.due.slice(0, 10);
    const now = kst(new Date().toISOString()).slice(0, 16);
    const late = live.filter((t) => t.due && (t.due.length > 10 ? t.due < now : t.due < td));
    const rest = live.filter((t) => !late.includes(t));
    const week = addDays(td, 7);
    const tags = [...new Set(data.todos.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b, 'ko'));
    const chip = (v, label) => { const c = el('button', {class: 'tk-chip', type: 'button', 'aria-pressed': tag === v ? 'true' : 'false'}, label); c.onclick = () => { tag = v; draw(o); }; return c; };
    const more = el('button', {class: 'tk-more', type: 'button'}, showDone ? '끝낸 것 접기' : '끝낸 것 모두 보기');
    more.onclick = () => { showDone = !showDone; draw(o); };
    root.replaceChildren(...[
      el('div', {class: 'tk-top'}, el('h1', {}, live.length ? `할 일 ${live.length}개 남음` : '남은 할 일이 없어요'),
        el('p', {}, late.length ? el('span', {class: 'late'}, `마감 지난 것 ${late.length}`) : null, late.length ? ', ' : '',
          `오늘 마감 ${rest.filter((t) => day(t) === td).length}, 오늘 끝낸 것 `, el('b', {}, doneToday.length))),
      el('div', {class: 'tk-bar'}, chip('', '전체'), tags.map((x) => chip(x, x)), el('span', {class: 'sp'}),
        el('span', {class: 'tk-who'}, '김실장이 챙겨요. 끝낸 일은 김실장에게 말하면 체크돼요.')),
      data.todos.length ? null : el('p', {class: 'tk-empty'}, '아직 할 일이 없어요. 김실장에게 할 일을 챙겨 달라고 말해 보세요.'),
      group('마감 지남', late, td, o, 'late'),
      group('오늘', rest.filter((t) => day(t) === td), td, o),
      group('이번 주', rest.filter((t) => day(t) > td && day(t) <= week), td, o),
      group('나중', rest.filter((t) => day(t) > week), td, o),
      group('마감 없음', rest.filter((t) => !t.due), td, o),
      group(showDone ? '끝낸 것' : '오늘 끝낸 것', showDone ? doneAll : doneToday, td, o),
      doneAll.length > doneToday.length || showDone ? more : null].filter(Boolean));
  }

  window.hubTasks = async (root, opt) => {
    if (!document.getElementById('tk-css')) document.head.append(el('style', {id: 'tk-css'}, CSS));
    const o = {root, ...opt};
    if (!opt.server) { root.replaceChildren(el('p', {class: 'tk-empty'}, '할 일은 새 주소(wood-hub.pages.dev)에서만 보여요.')); return; }
    if (!data) root.replaceChildren(el('p', {class: 'loading'}, '불러오는 중'));
    try {
      data = await get('?status=all&limit=500', o);
      cache = {};
      draw(o);
    } catch (e) {
      root.replaceChildren(el('p', {class: 'tk-empty err'}, '할 일을 불러오지 못했어요: ' + e.message));
    }
  };
})();
