/* 일일 보고 스크랩: 항목 담기, 한 줄 메모, 모아 보기.
 * - 저장은 서버(/api/scraps, D1). 기기 암호를 넣은 기기만 되고, 암호 창은 bot.js 의 hubUnlock.
 * - index.html 이 보고를 그린 뒤 dailyScrap.decorate(date)를 부른다.
 * - GitHub·스킬 항목에는 deep.js 의 심화 버튼(dailyDeep.attach)이 맨 앞에 붙는다.
 * - window.dailyShareItem({cat, date, title, url, li})이 있으면 공유 버튼도 붙인다(스크랩 목록에서는 li 없음).
 */
(function (root) {
  'use strict';
  // 같은 항목인지 가르는 이름표. 랭킹은 날마다 다시 나오므로 저장소·모델 이름으로, 나머지는 날짜·제목·링크로.
  function keyOf(it) {
    var t = it.title.trim();
    if (/^[\w.-]+\/[\w.-]+$/.test(t)) return 'repo|' + t.toLowerCase().slice(0, 500);
    if (it.cat === 3) return 'llm|' + (t.replace(/\s*\(.*$/, '') || t).toLowerCase().slice(0, 500);
    return ['item', it.date, it.cat, t.slice(0, 200), it.url.slice(0, 300)].join('|');
  }

  var CATS = {1: 'AI 소식', 2: 'X', 3: 'LLM 랭킹', 4: 'GitHub', 5: '스킬'};
  var MARK = '<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2h8v12l-4-3-4 3z"/></svg>';
  var SHARE = '<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 10V2M5 4.5 8 1.8l3 2.7M4.5 7H3v7h10V7h-1.5"/></svg>';
  var list = null;      // 담은 것(최근 먼저). null = 아직 못 읽음
  var cat = 0;          // 목록에서 고른 분야(0 = 전체)
  var opt, view, btn, toastEl, toastTimer, jumpTo = '', pushed = false;
  var startOpen = !!root.location && root.location.hash === '#scrap';

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function button(html, fn, cls) { var b = el('button', cls); b.type = 'button'; b.innerHTML = html; b.addEventListener('click', fn); return b; }
  function find(key) { return (list || []).filter(function (x) { return x.key === key; })[0]; }
  function catName(c) { return CATS[c] || '기타'; }
  function dayName(d) { var p = d.split('-'); return +p[1] + '월 ' + +p[2] + '일'; }

  function toast(msg, undo) {
    if (toastEl) toastEl.remove();
    clearTimeout(toastTimer);
    var t = toastEl = el('div', 'toast');
    t.setAttribute('role', 'status');
    t.appendChild(el('span', '', msg));
    if (undo) t.appendChild(button('되돌리기', function () { t.remove(); undo(); }));
    document.body.appendChild(t);
    toastTimer = setTimeout(function () { t.remove(); }, 6000);
  }

  // ask = 암호가 없으면 암호 창을 띄운다
  async function api(method, body, ask) {
    var r;
    try { r = await fetch('/api/scraps', {method: method, headers: {'content-type': 'application/json'}, body: body && JSON.stringify(body)}); }
    catch (e) { throw new Error('서버에 닿지 못했어요. 인터넷 연결을 확인해 주세요.'); }
    var j = await r.json().catch(function () { return null; });
    if (r.ok && j) return j;
    if (j && j.error && j.error.type === 'hub_locked') {
      if (ask && root.hubUnlock && await root.hubUnlock()) return api(method, body, false);
      var e = new Error('이 기기에서 암호를 넣어야 스크랩할 수 있어요.'); e.locked = true; throw e;
    }
    throw new Error((j && j.error && j.error.message) || '스크랩 서버가 답하지 않았어요 (HTTP ' + r.status + ').');
  }
  async function load(ask) { list = (await api('GET', null, ask)).scraps; refresh(); }
  async function add(it) {
    var x = (await api('POST', it, true)).scrap;
    if (!list) return load(false); // 방금 암호를 넣은 기기
    list = list.filter(function (y) { return y.key !== x.key; });
    list.push(x);
    list.sort(function (a, b) { return a.created < b.created ? 1 : a.created > b.created ? -1 : 0; });
    refresh();
  }
  async function remove(x) {
    await api('DELETE', {key: x.key}, true);
    list = list.filter(function (y) { return y.key !== x.key; });
    refresh();
    toast('스크랩에서 뺐어요', function () { add(x).catch(oops); });
  }
  async function saveMemo(x, memo) { await api('PATCH', {key: x.key, memo: memo}, true); x.memo = memo.trim(); refresh(); }
  function oops(e) { toast(e.message); }

  // 누르는 동안 두 번 눌리지 않게
  function busy(b, job) { b.disabled = true; job().catch(oops).then(function () { b.disabled = false; }); }

  function openMemo(box, before, x) {
    if (box.querySelector('.memo-form')) return;
    var old = box.querySelector('.memo'); if (old) old.hidden = true;
    var f = el('form', 'memo-form'), i = el('input'), s = el('button', '', '저장');
    i.value = x.memo; i.maxLength = 200; i.placeholder = '왜 담았는지 한 줄'; i.setAttribute('aria-label', '메모');
    f.appendChild(i); f.appendChild(s);
    f.addEventListener('submit', function (e) { e.preventDefault(); busy(s, function () { return saveMemo(x, i.value); }); });
    f.addEventListener('keydown', function (e) { if (e.key === 'Escape') { f.remove(); if (old) old.hidden = false; } });
    box.insertBefore(f, before);
    i.focus();
  }
  function shareButton(it, li) {
    return button(SHARE + '공유', function () { root.dailyShareItem({cat: it.cat, date: it.date, title: it.title, url: it.url, li: li}); });
  }

  // ---------- 보고 화면의 항목 줄 ----------
  function readItem(li, c, date) {
    var a = li.querySelector('.item-link a, a[href^="http"]');
    var it = {cat: c, date: date, title: li.querySelector('.item-title').textContent.trim().slice(0, 500), url: a && a.href.length <= 2000 ? a.href : ''};
    it.body = [].map.call(li.querySelectorAll('.item-desc, .item-benefit'), function (p) { return p.textContent.trim(); })
      .filter(function (t) { return t && !/^https?:\/\//.test(t); }).join('\n').slice(0, 6000);
    it.key = keyOf(it);
    return it;
  }
  function drawRow(li, it) {
    var hadFocus = li.contains(document.activeElement) && document.activeElement.classList.contains('sc');
    li.querySelectorAll('.item-actions, .memo, .memo-form').forEach(function (e) { e.remove(); });
    var x = find(it.key), row = el('div', 'item-actions');
    if (x && x.memo) li.appendChild(el('p', 'memo', x.memo));
    var b = button(MARK + (x ? '스크랩함' : '스크랩'), function () { busy(b, function () { return x ? remove(x) : add(it); }); }, 'sc');
    b.setAttribute('aria-pressed', String(!!x));
    row.appendChild(b);
    if (x) row.appendChild(button(x.memo ? '메모 고치기' : '메모 남기기', function () { openMemo(li, row, x); }));
    if (root.dailyShareItem) row.appendChild(shareButton(it, li));
    li.appendChild(row);
    if (root.dailyDeep && (it.cat === 4 || it.cat === 5) && it.key.indexOf('repo|') === 0) root.dailyDeep.attach(li, row, it.title.trim());
    if (hadFocus) b.focus();
  }
  var rows = [];
  function decorate(date) {
    rows = [];
    var c = 0;
    [].forEach.call(opt.report.children, function (e) {
      if (e.tagName === 'H2') { var m = e.textContent.match(/^\s*\[(\d{1,2})\]/); c = m ? +m[1] : 0; return; }
      if (!c || !/^[OU]L$/.test(e.tagName)) return;
      [].forEach.call(e.children, function (li) { if (li.querySelector('.item-title')) rows.push({li: li, it: readItem(li, c, date)}); });
    });
    rows.forEach(function (r) {
      drawRow(r.li, r.it);
      if (r.it.key === jumpTo) r.li.scrollIntoView({block: 'start'});
    });
    jumpTo = '';
    if (startOpen) { startOpen = false; root.history.replaceState(null, '', '#scrap'); show(true); }
  }

  // ---------- 모아 보기 ----------
  function drawList() {
    view.innerHTML = '';
    view.appendChild(el('h2', 'big', '스크랩'));
    if (!list) {
      view.appendChild(el('p', 'sub', '이 기기에서 암호를 넣으면 스크랩을 볼 수 있어요.'));
      var f0 = el('div', 'filters');
      var b0 = button('스크랩 열기', function () { busy(b0, function () { return load(true); }); });
      f0.appendChild(b0); view.appendChild(f0);
      return;
    }
    view.appendChild(el('p', 'sub', list.length ? '최근에 담은 순서예요. 이 목록은 나만 볼 수 있어요.' : '아직 담은 항목이 없어요. 보고에서 항목 아래 "스크랩"을 누르면 여기에 모여요.'));
    if (!list.length) return;
    var counts = {};
    list.forEach(function (x) { counts[x.cat] = (counts[x.cat] || 0) + 1; });
    if (!counts[cat]) cat = 0;
    var filters = el('div', 'filters');
    [0].concat(Object.keys(counts).map(Number)).forEach(function (c) {
      var b = button((c ? catName(c) : '전체') + '<span>' + (c ? counts[c] : list.length) + '</span>', function () { cat = c; drawList(); });
      b.setAttribute('aria-pressed', String(cat === c));
      filters.appendChild(b);
    });
    view.appendChild(filters);
    var ul = el('ul', 'scraps');
    list.forEach(function (x) { if (!cat || x.cat === cat) ul.appendChild(drawScrap(x)); });
    view.appendChild(ul);
  }
  function drawScrap(x) {
    var li = el('li');
    li.appendChild(el('p', 'from', catName(x.cat) + ', ' + dayName(x.date) + ' 보고'));
    li.appendChild(el('p', 't', x.title));
    if (x.body) {
      // 두 줄만 보이고, 누르면 펼친다
      var d = el('p', 'd', x.body), flip = function () { d.setAttribute('aria-expanded', String(li.classList.toggle('open'))); };
      d.tabIndex = 0; d.setAttribute('role', 'button'); d.setAttribute('aria-expanded', 'false');
      d.addEventListener('click', flip);
      d.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
      li.appendChild(d);
    }
    if (/^https?:\/\//.test(x.url)) {
      var p = el('p', 'item-link'), a = el('a', '', x.url);
      a.href = x.url; a.target = '_blank'; a.rel = 'noopener';
      p.appendChild(a); li.appendChild(p);
    }
    if (x.memo) li.appendChild(el('p', 'memo', x.memo));
    var row = el('div', 'item-actions');
    row.appendChild(button(x.memo ? '메모 고치기' : '메모 남기기', function () { openMemo(li, row, x); }));
    row.appendChild(button('그날 보고', function () { jumpTo = x.key; show(false); pushed = false; opt.go(x.date); }));
    if (root.dailyShareItem) row.appendChild(shareButton(x));
    var out = button('빼기', function () { busy(out, function () { return remove(x); }); });
    row.appendChild(out);
    li.appendChild(row);
    return li;
  }

  function isOpen() { return !view.hidden; }
  function drawButton() {
    btn.innerHTML = MARK + '<span></span>';
    btn.lastChild.textContent = isOpen() ? '보고로 돌아가기' : '스크랩';
    if (!isOpen() && list) btn.appendChild(el('b', '', list.length));
  }
  function refresh() {
    drawButton();
    if (isOpen()) drawList();
    rows.forEach(function (r) { drawRow(r.li, r.it); });
  }
  function show(on) {
    if (on === isOpen()) return;
    view.hidden = !on;
    document.body.classList.toggle('on-scrap', on);
    drawButton();
    if (on) drawList();
    root.scrollTo(0, 0);
  }
  function openView() {
    root.history.pushState(null, '', '#scrap'); pushed = true;
    show(true);
    if (!list) load(true).catch(function (e) { if (!e.locked) oops(e); });
  }
  function closeView() {
    if (pushed) { root.history.back(); return; } // popstate 가 닫는다
    show(false);
    root.history.replaceState(null, '', '#' + opt.current());
  }

  // opt: {report, view, button, go(date), current()}
  function mount(o) {
    opt = o; view = o.view; btn = o.button;
    btn.addEventListener('click', function () { if (isOpen()) closeView(); else openView(); });
    root.addEventListener('popstate', function () {
      var h = root.location.hash.slice(1);
      pushed = false;
      show(h === 'scrap');
      if (/^\d{4}-\d{2}-\d{2}$/.test(h) && h !== opt.current()) opt.go(h);
    });
    drawButton();
    load(false).catch(function () { /* 암호 없는 기기: 버튼만 보이고, 누르면 암호를 묻는다 */ });
  }

  root.dailyScrap = {keyOf: keyOf, mount: mount, decorate: decorate};
})(typeof window !== 'undefined' ? window : globalThis);
