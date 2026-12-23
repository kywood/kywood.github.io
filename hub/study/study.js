/* 공부 메뉴 (hub/study/). 목록과 강의 페이지, 등록한 주제 페이지(topics.js)가 같이 쓴다.
 * 진도: 서버 모드(kywood.github.io가 아닌 곳)에서 암호 연 기기면 /api/study/<강의>에 저장해 폰·PC가 같이 본다.
 *       못 열었으면 이 기기(localStorage)에만 저장하고, 나중에 열면 서버로 올린다.
 * 묻기 봇: window.hubStudyScope()가 지금 보는 주차를 bot.js에 알려 준다.
 */
(function () {
  'use strict';
  var SERVER = location.hostname !== 'kywood.github.io';
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; }); };
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };

  function toast(t) {
    var el = document.createElement('div');
    el.className = 'toast'; el.setAttribute('role', 'status'); el.textContent = t;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 1800);
  }

  // ---------- 진도 ----------
  var localKey = function (c) { return 'hub.study.' + c; };
  var synced = false;

  async function loadProgress(course) {
    var local = store.get(localKey(course), {});
    if (!SERVER) return local;
    var r = await fetch('/api/study/' + course, {cache: 'no-store'}).catch(function () { return null; });
    if (!r || !r.ok) { synced = false; return local; }
    var done = ((await r.json().catch(function () { return null; })) || {}).done || {};
    synced = true;
    // 기기에만 있던 체크는 서버로 올린다(열기 전에 체크한 것).
    for (var k in local) {
      if (!done[k]) {
        var p = await send(course, k, true);
        if (p) done = p;
      }
    }
    store.set(localKey(course), done);
    return done;
  }
  async function send(course, step, done) {
    var r = await fetch('/api/study/' + course, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({step: step, done: done})}).catch(function () { return null; });
    if (!r || !r.ok) return null;
    return ((await r.json().catch(function () { return null; })) || {}).done || null;
  }
  async function mark(course, state, step, done) {
    if (done) state[step] = state[step] || new Date().toISOString(); else delete state[step];
    store.set(localKey(course), state);
    if (SERVER && synced) {
      var p = await send(course, step, done);
      if (!p) { synced = false; showSync(); toast('서버에 저장하지 못해서 이 기기에만 저장했어요.'); }
    }
  }
  function showSync() {
    var el = $('#sync');
    if (el) el.classList.toggle('hidden', !SERVER || synced);
  }
  async function unlock(after) {
    for (var i = 0; i < 50 && !window.hubUnlock; i++) await new Promise(function (res) { setTimeout(res, 100); });
    if (window.hubUnlock && await window.hubUnlock()) after();
  }

  // ---------- 공부 목록 ----------
  async function initList(root) {
    var list = await fetch('index.json', {cache: 'no-store'}).then(function (r) { return r.json(); }).catch(function () { return null; });
    // 등록한 주제(서버)가 먼저, 저장소에 있는 강의가 그다음
    var mine = SERVER ? await fetch('/api/topics', {cache: 'no-store'}).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }) : {topics: []};
    list = ((mine && mine.topics) || []).map(function (t) { return Object.assign({topic: true}, t); }).concat(Array.isArray(list) ? list : []);
    var warn = mine ? '' : '<p class="empty">등록한 주제를 불러오지 못했어요. 새로고침해 주세요.</p>';
    if (!list.length) { root.innerHTML = warn || '<p class="empty">아직 올린 강의가 없어요.</p>'; return; }
    var states = {};
    await Promise.all(list.map(async function (c) { states[c.id] = await loadProgress(c.id); }));
    showSync();
    root.innerHTML = warn + list.map(function (c) {
      var st = states[c.id], unit = c.topic ? '단원' : '주차', ready = (c.weeks || []).filter(function (w) { return w.steps && w.steps.length; });
      var total = 0, got = 0, cur = null;
      ready.forEach(function (w) {
        var n = w.steps.filter(function (s) { return st[s]; }).length;
        total += w.steps.length; got += n;
        if (!cur && n < w.steps.length) cur = {w: w, n: n};
      });
      var bars = (c.weeks || []).map(function (w) {
        var all = w.steps && w.steps.length && w.steps.every(function (s) { return st[s]; });
        return '<i class="' + (all ? 'd' : cur && cur.w.n === w.n ? 'n' : c.topic && !w.steps ? 'x' : '') + '"></i>';
      }).join('');
      var where = cur ? cur.w.n + unit + ' ' + (cur.n ? '진행 중 · ' + cur.n + '/' + cur.w.steps.length + '단계' : '시작 전')
        : ready.length < (c.weeks || []).length ? ready.length + unit + '까지 다 했어요 · ' + (c.topic ? '다음 단원을 만들 수 있어요' : '다음 주차 준비 중') : '다 끝냈어요';
      var href = (c.topic ? './topic/?id=' + encodeURIComponent(c.id) : './' + c.id + '/') + '#w' + (cur ? cur.w.n : c.topic ? ready.length : 1);
      return '<a class="card" href="' + esc(href) + '"><div class="n">' + esc(c.title) + '</div><div class="o">' + esc(c.desc) + '</div>' +
        '<div class="m"><span class="mini" aria-hidden="true">' + bars + '</span><span>' + esc(where) + '</span><span class="go">' + (got ? '이어서 하기' : '시작하기') + '</span></div></a>';
    }).join('');
  }

  // ---------- 강의 페이지 ----------
  async function initCourse(main) {
    var course = main.dataset.course, unit = main.dataset.unit || '주차';
    var weeks = $$('section[data-week]', main);
    var tabs = $$('.wk', main);
    var state = await loadProgress(course);
    showSync();

    function weekNo() {
      var m = (location.hash || '').match(/^#w(\d+)$/);
      var n = m ? +m[1] : 0;
      if (!weeks.some(function (s) { return +s.dataset.week === n; })) {
        // 처음 들어오면 덜 끝낸 첫 주차
        var first = weeks.find(function (s) { var st = $$('[data-step]', s); return st.length && st.some(function (x) { return !state[x.dataset.step]; }); });
        n = first ? +first.dataset.week : 1;
      }
      return n;
    }
    function render() {
      var n = weekNo();
      weeks.forEach(function (s) { s.hidden = +s.dataset.week !== n; });
      tabs.forEach(function (t) {
        var w = +t.dataset.week, sec = weeks.find(function (s) { return +s.dataset.week === w; });
        var ids = sec ? $$('[data-step]', sec).map(function (x) { return x.dataset.step; }) : [];
        var got = ids.filter(function (id) { return state[id]; }).length;
        t.setAttribute('aria-selected', String(w === n));
        t.classList.toggle('done', !!ids.length && got === ids.length);
        t.classList.toggle('soon', !ids.length);
        $('i', t).innerHTML = ids.length && got && got < ids.length ? '<u style="width:' + Math.round(got / ids.length * 100) + '%"></u>' : '';
      });
      var sec = weeks.find(function (s) { return +s.dataset.week === n; });
      var now = null;
      $$('.step', sec).forEach(function (li) {
        var ok = !!state[li.dataset.step];
        li.classList.toggle('ok', ok);
        if (!ok && !now) now = li;
        var b = $('.chk', li);
        b.setAttribute('aria-pressed', String(ok));
        b.textContent = ok ? '✓' : b.dataset.n;
      });
      $$('.step', sec).forEach(function (li) { li.classList.toggle('now', li === now); });
      $$('.task [data-step]', sec).forEach(function (b) {
        var ok = !!state[b.dataset.step];
        b.setAttribute('aria-pressed', String(ok));
        b.textContent = (ok ? '✓ ' : '') + b.dataset.n + unit + ' 끝냈어요';
        b.closest('.task').classList.toggle('ok', ok);
      });
    }

    $$('.step', main).forEach(function (li, i, all) {
      var b = $('.chk', li);
      b.dataset.n = String(all.filter(function (x) { return x.closest('section') === li.closest('section'); }).indexOf(li) + 1);
      b.setAttribute('aria-label', $('h3', li).textContent.trim() + ' 했음');
    });
    main.addEventListener('click', async function (e) {
      var t = e.target.closest('button');
      if (!t) return;
      if (t.classList.contains('wk')) { location.hash = '#w' + t.dataset.week; return; }
      if (t.classList.contains('cp')) {
        var code = $('code', t.parentElement).textContent;
        try { await navigator.clipboard.writeText(code); toast('복사했어요. 터미널에 붙여 넣으세요.'); }
        catch (err) { toast('복사가 안 됐어요. 직접 골라 복사해 주세요.'); }
        return;
      }
      if (t.classList.contains('ask')) { if (window.hubBot) window.hubBot.open(scope()); return; }
      var step = t.classList.contains('chk') ? t.closest('.step').dataset.step : t.dataset.step;
      if (step) { await mark(course, state, step, !state[step]); render(); }
    });
    var syncBtn = $('#syncOpen');
    if (syncBtn) syncBtn.addEventListener('click', function () { unlock(async function () { state = await loadProgress(course); showSync(); render(); }); });
    window.addEventListener('hashchange', function () { render(); window.scrollTo({top: $('.weeks', main).offsetTop - 80}); });
    render();

    function scope() {
      var n = weekNo(), sec = weeks.find(function (s) { return +s.dataset.week === n; });
      var tab = tabs.find(function (t) { return +t.dataset.week === n; });
      var c = sec.cloneNode(true);
      $$('button', c).forEach(function (b) { b.remove(); });
      $$('details', c).forEach(function (d) { d.setAttribute('open', ''); });
      return {type: 'study', course: course, title: main.dataset.title, week: n, unit: unit, weekTitle: tab ? $('span', tab).textContent : '',
        text: c.textContent.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim(), source: main.dataset.source || ''};
    }
    window.hubStudyScope = scope;
  }

  window.hubStudy = {initCourse: initCourse, reload: function () { return initList($('#courses')); }};

  function init() {
    var listRoot = $('#courses'), main = $('main[data-course]');
    var syncBtn = $('#syncOpen');
    if (listRoot) {
      initList(listRoot);
      if (syncBtn) syncBtn.addEventListener('click', function () { unlock(function () { initList(listRoot); }); });
    }
    if (main) initCourse(main);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
