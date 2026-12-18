// 방송국 앵커·세트 페이지. body[data-page]가 anchor면 앵커, set이면 세트.
// 읽기: /api/broadcast/studio (공개), /api/broadcast (방송국이 알려 온 "실제로 쓴 것").
// 고치기: POST /api/broadcast/studio, 그림 바꾸기: PUT /api/broadcast/asset/… (이 기기 암호. 없으면 bot.js의 암호 창)
(function () {
  'use strict';
  var PAGE = document.body.dataset.page;
  var NAME = {news: '뉴스', gitrank: 'GitHub 랭킹'};
  var WX = {clear: {t: '맑음', i: '☀️'}, cloudy: {t: '흐림', i: '☁️'}, rain: {t: '비', i: '🌧️'}, snow: {t: '눈', i: '❄️'}};
  var FROM = {saved: '보관 그림', 'default': '기본 그림'};
  var WEEK = '일월화수목금토';
  var data = null, list = [], show = (location.hash.slice(1) || 'news'), busy = false;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; }); };
  var md = function (d) { return d ? (+d.slice(5, 7)) + '/' + (+d.slice(8, 10)) : ''; };
  var dayLabel = function (d) { var w = new Date(d + 'T00:00:00Z').getUTCDay(); return (+d.slice(5, 7)) + '월 ' + (+d.slice(8, 10)) + '일(' + WEEK[w] + ')'; };

  function toast(t) {
    var el = document.createElement('div');
    el.className = 'toast'; el.setAttribute('role', 'status'); el.textContent = t;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 3500);
  }
  async function unlock() {
    for (var i = 0; i < 50 && !window.hubUnlock; i++) await new Promise(function (res) { setTimeout(res, 100); });
    return window.hubUnlock ? window.hubUnlock() : false;
  }
  // 잠겨 있으면 암호 창을 띄우고 한 번 더 보낸다
  async function send(url, init) {
    var r = await fetch(url, init);
    if (r.status === 401 && await unlock()) r = await fetch(url, init);
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(j.error && j.error.message || '저장하지 못했어요.');
    return j;
  }

  async function load() {
    var r = await fetch('/api/broadcast/studio', {cache: 'no-store'}).catch(function () { return null; });
    if (!r || !r.ok) { $('main').innerHTML = '<p class="msg">설정을 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.</p>'; return; }
    data = await r.json();
    var b = await fetch('/api/broadcast', {cache: 'no-store'}).then(function (x) { return x.ok ? x.json() : null; }).catch(function () { return null; });
    list = b && Array.isArray(b.broadcasts) ? b.broadcasts : [];
    list.forEach(function (x) { if (x.show_name && !NAME[x.show]) NAME[x.show] = x.show_name; });
    if (!cur()) show = data.shows[0].show;
    render();
  }
  var cur = function () { return data && data.shows.filter(function (s) { return s.show === show; })[0]; };

  function tabs() {
    $('shows').innerHTML = data.shows.map(function (s) {
      var sub = PAGE === 'anchor'
        ? (s.anchor.stage ? s.anchor.stage + '단계 / ' + s.anchor.stages : '그림 없음')
        : (s.set.key ? WX[s.set.key].t + ' · ' + (s.set.mode === 'manual' ? '직접' : '자동') : '그림 없음');
      return '<button role="tab" data-show="' + esc(s.show) + '" aria-selected="' + (s.show === show) + '"><b>' + esc(NAME[s.show] || s.show) + '</b><span>' + esc(sub) + '</span></button>';
    }).join('');
  }

  // 오늘 화면 미리보기: 배경 위에 앵커(둘 다 1920×1080 전체 화면, 앵커는 투명 배경)
  function stage(s, label, sub) {
    var bg = s.set.url ? '<img class="bg" alt="" src="' + esc(s.set.url) + '">' : '';
    var fg = PAGE === 'anchor' && s.anchor.url ? '<img class="bg" alt="" src="' + esc(s.anchor.url) + '">' : '';
    var none = !bg && !fg ? '<div class="none">아직 올린 그림이 없어요. 방송국이 올리면 여기에 보여요.</div>' : '';
    return '<div class="stagepic">' + bg + fg + none + '<div class="chyron"><b>' + label + '</b><span>' + esc(sub) + '</span></div></div>';
  }

  function used(cols) {
    var rows = list.filter(function (b) { return b.show === show && b.studio; })
      .sort(function (a, b) { return a.day < b.day ? 1 : -1; }).slice(0, 7);
    if (!rows.length) return '<p class="muted">방송국이 아직 알려 온 기록이 없어요. 제작할 때 info.studio로 알려 주면 여기에 쌓여요.</p>';
    return '<table><thead><tr>' + cols.map(function (c) { return '<th>' + c + '</th>'; }).join('') + '<th></th></tr></thead><tbody>' +
      rows.map(function (b) {
        var st = b.studio, f = FROM[st.from];
        var set = st.set ? WX[st.set].t : '–';
        var mid = PAGE === 'anchor'
          ? '<td>' + (st.anchor ? st.anchor + '단계' : '–') + '</td><td>' + set + '</td>'
          : '<td>' + esc(st.weather || '–') + '</td><td>' + set + '</td>';
        return '<tr><td>' + esc(dayLabel(b.day)) + '</td>' + mid + '<td class="diff">' + (f ? f + '로 만듦' : '') + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  function render() {
    tabs();
    var s = cur();
    $('whatsub').textContent = dayLabel(data.date) + ' 제작에 쓰는 ' + (PAGE === 'anchor' ? '앵커' : '배경');
    if (PAGE === 'anchor') renderAnchor(s); else renderSet(s);
  }

  function renderAnchor(s) {
    var a = s.anchor, n = a.stages, days = a.period_days;
    var head;
    if (!n) head = '<div class="big">–</div><p class="muted">단계 그림이 아직 없어요.</p>';
    else {
      var next = a.all[a.stage] && a.all[a.stage].from;
      head = '<div class="big">' + a.stage + '단계 <small>/ ' + n + '단계</small></div>' +
        (a.all[a.stage - 1].from ? '<p>' + md(a.all[a.stage - 1].from) + '부터' + (next ? ' · 다음 단계는 ' + md(next) + '부터' : ' · 목표 단계') + '</p>' : '') +
        (a.used_stage !== a.stage ? '<p class="muted">이 편은 ' + a.stage + '단계 그림이 없어 ' + a.used_stage + '단계 그림을 써요.</p>' : '') +
        '<span class="lock' + (a.locked ? ' on' : '') + '">' + (a.locked ? a.locked + '단계로 고정 (두 편 모두)' : '자동 계산 중 (고정 안 함)') + '</span>' +
        (a.locked ? ' <button class="btn" data-act="unlock">고정 풀기</button>' : '');
      if (a.start && days) {
        var e = Math.max(0, Math.min(a.day, days));
        var segs = a.all.map(function (x, i) {
          var from = Math.ceil(i * days / n), to = Math.ceil((i + 1) * days / n);
          var cls = i + 1 < a.stage ? 'past' : i + 1 === a.stage ? 'cur' : '';
          return '<div class="seg ' + cls + '" style="left:' + (from / days * 100) + '%;width:' + ((to - from) / days * 100) + '%"><span>' + (i + 1) + '단계</span></div>';
        }).join('');
        var end = new Date(Date.parse(a.start + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
        head += '<div class="ruler" role="img" aria-label="다이어트 ' + (a.day + 1) + '일째, 전체 ' + days + '일">' +
          '<div class="track">' + segs + '<div class="needle" style="left:' + (e / days * 100) + '%"><i>' + (a.day < 0 ? '시작 전' : '오늘 ' + (a.day + 1) + '일째') + '</i></div></div>' +
          '<div class="ends"><span>' + md(a.start) + ' 시작</span><span>' + md(end) + ' 목표</span></div></div>';
      } else head += '<p class="note">시작 날짜와 기간을 정하면 날짜에 따라 단계가 바뀌어요. 지금은 1단계예요.</p>';
    }
    var slots = a.all.slice();
    if (n < 5) slots.push({stage: n + 1, url: null, from: null, add: true});
    var cards = slots.map(function (x) {
      var k = x.stage, isCur = k === a.stage;
      var title = k === 1 ? '1단계 · 시작' : k === n && !x.add ? k + '단계 · 목표' : k + '단계';
      return '<article class="card' + (isCur ? ' cur' : '') + '"><div class="pic">' +
        (x.url ? '<img alt="' + k + '단계 앵커" loading="lazy" src="' + esc(x.url) + '">' : '<div class="empty">' + (x.add ? '단계 더하기' : '이 편 그림 없음') + '</div>') +
        (isCur ? '<span class="tag">오늘</span>' : '') + '</div><div class="body"><b>' + title + '</b><small>' + (x.from ? md(x.from) + '부터' : '&nbsp;') + '</small>' +
        '<div class="acts">' + (!x.add && a.locked !== k ? '<button class="btn" data-act="lock" data-k="' + k + '">이 단계로 고정</button>' : '') +
        '<button class="btn" data-act="pic" data-kind="anchor" data-slot="' + k + '">' + (x.url ? '그림 바꾸기' : '그림 올리기') + '</button></div></div></article>';
    }).join('');
    var unitWeek = a.period_unit === 'week';
    var pn = days ? (unitWeek ? days / 7 : days) : '';
    $('main').innerHTML =
      '<section class="today" aria-labelledby="h1">' + stage(s, '오늘 화면', n ? '앵커 ' + (a.used_stage || '') + '단계 · ' + (s.set.key ? WX[s.set.key].t + ' 세트' : '배경 없음') : '앵커 그림 없음') +
      '<div class="info"><h2 id="h1">오늘 쓰는 단계</h2>' + head + '</div></section>' +
      '<section aria-labelledby="h2"><h2 id="h2">' + esc(NAME[show] || show) + ' 단계별 앵커 그림 (' + a.all.filter(function (x) { return x.url; }).length + '장)</h2>' +
      '<div class="strip" style="--n:' + slots.length + '">' + cards + '</div>' +
      '<p class="note">그림은 방송국이 1920×1080 투명 배경으로 올립니다. 여기서 바꾸면 다음 제작부터 새 그림을 씁니다.</p></section>' +
      '<section class="row"><form class="conf" id="conf" aria-labelledby="h3"><h2 id="h3">기간 정하기 (두 편 같이)</h2>' +
      '<label>시작 날짜<input type="date" name="start" required value="' + esc(a.start || '') + '"></label>' +
      '<label>목표까지 걸리는 기간<span class="pair"><input type="number" name="n" min="1" required value="' + pn + '">' +
      '<select name="unit"><option value="day"' + (unitWeek ? '' : ' selected') + '>일</option><option value="week"' + (unitWeek ? ' selected' : '') + '>주</option></select></span></label>' +
      '<p class="muted" id="calc" style="margin:0;font-size:14px"></p><div><button class="btn main">저장</button></div></form>' +
      '<div><h2>최근에 실제로 쓴 것</h2>' + used(['날짜', '앵커', '세트']) + '</div></section>';
    calc();
  }
  function calc() {
    var f = $('conf'); if (!f) return;
    var n = +f.n.value, d = n * (f.unit.value === 'week' ? 7 : 1), st = cur().anchor.stages;
    $('calc').textContent = n > 0 && st ? (f.unit.value === 'week' ? n + '주(' + d + '일)' : d + '일') + ' ÷ ' + st + '단계 = 약 ' + Math.round(d / st * 10) / 10 + '일마다 한 단계' : '';
  }

  function renderSet(s) {
    var t = s.set, w = t.weather, manual = t.mode === 'manual';
    var sub = t.key ? WX[t.key].t + (manual ? ' · 직접 고름' : ' · 서울 아침 날씨에 맞춤') : '배경 없음';
    if (t.key && t.wanted !== t.key) sub += ' (' + WX[t.wanted].t + ' 그림이 없어 맑음)';
    var wx = w ? '<div class="wx"><span class="ico" aria-hidden="true">' + WX[w.key].i + '</span><div class="big">' + WX[w.key].t +
        ' <small>' + (w.temp_morning != null ? '아침 ' + Math.round(w.temp_morning) + '° · ' : '') + (w.temp_max != null ? '최고 ' + Math.round(w.temp_max) + '°' : '') + '</small></div></div>' +
        '<p class="muted" style="font-size:14px">' + dayLabel(data.date) + ' 오전 6~9시 예보 · ' + new Date(w.fetched).toLocaleTimeString('ko-KR', {hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul'}) + '에 받음</p>'
      : '<p class="muted">날씨를 받지 못했어요. 자동이면 맑음 배경을 씁니다.</p>';
    var cards = Object.keys(WX).map(function (k) {
      var x = t.all.filter(function (a) { return a.key === k; })[0], isCur = k === t.key;
      return '<article class="card' + (isCur ? ' cur' : '') + '"><div class="pic">' +
        (x.url ? '<img alt="' + WX[k].t + ' 배경" loading="lazy" src="' + esc(x.url) + '">' : '<div class="empty">그림 없음</div>') +
        (isCur ? '<span class="tag">오늘</span>' : '') + '</div><div class="body"><b>' + WX[k].i + ' ' + WX[k].t + '</b><small>' + (x.updated ? md(x.updated.slice(0, 10)) + ' 올림' : '&nbsp;') + '</small>' +
        '<div class="acts">' + (manual && x.url && !isCur ? '<button class="btn main" data-act="pick" data-k="' + k + '">이 배경 쓰기</button>' : '') +
        '<button class="btn" data-act="pic" data-kind="set" data-slot="' + k + '">' + (x.url ? '그림 바꾸기' : '그림 올리기') + '</button></div></div></article>';
    }).join('');
    $('main').innerHTML =
      '<section class="today" aria-labelledby="h1">' + stage(s, '오늘 배경', sub) +
      '<div class="info"><h2 id="h1">오늘 서울 아침 날씨</h2>' + wx +
      '<h2 style="margin-top:20px">배경 고르기 (' + esc(NAME[show] || show) + ')</h2><div class="seg2" role="group" aria-label="배경 고르는 방식">' +
      '<button data-act="mode" data-k="auto" aria-pressed="' + !manual + '">자동</button><button data-act="mode" data-k="manual" aria-pressed="' + manual + '">직접 고르기</button></div>' +
      '<p class="note">' + (manual ? '아래에서 고른 배경을 날씨와 상관없이 씁니다. 자동으로 돌리면 다시 날씨를 따릅니다.' : '서울 아침(6~9시) 날씨에 맞는 배경을 씁니다. 그 날씨 배경이 없으면 맑음 배경을 씁니다.') + '</p></div></section>' +
      '<section aria-labelledby="h2"><h2 id="h2">날씨별 배경 (' + t.all.filter(function (x) { return x.url; }).length + '장)</h2><div class="sets">' + cards + '</div>' +
      '<p class="note">그림은 방송국이 1920×1080으로 올립니다. 날씨 칸은 맑음 · 흐림 · 비 · 눈입니다.</p></section>' +
      '<section class="row"><div><h2>최근에 실제로 쓴 것</h2>' + used(['날짜', '날씨', '쓴 배경']) + '</div><div></div></section>';
  }

  async function save(body, done) {
    if (busy) return; busy = true;
    try {
      body.show = show;
      var j = await send('/api/broadcast/studio', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
      // 단계 설정은 두 편 공용이라 전체를 다시 읽는다
      busy = false; await load(); toast(done);
      return j;
    } catch (e) { toast(e.message); } finally { busy = false; }
  }

  function pickFile(kind, slot) {
    var inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,image/webp';
    inp.onchange = async function () {
      var f = inp.files[0]; if (!f) return;
      if (f.size > 1.5 * 1024 * 1024) { toast('그림은 1.5MB까지예요. 투명 배경은 WebP로 줄여 주세요.'); return; }
      busy = true;
      try {
        await send('/api/broadcast/asset/' + show + '/' + kind + '/' + slot, {method: 'PUT', headers: {'content-type': f.type || 'application/octet-stream'}, body: f});
        busy = false; await load(); toast('그림을 바꿨어요. 다음 제작부터 써요.');
      } catch (e) { toast(e.message); } finally { busy = false; }
    };
    inp.click();
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-show],[data-act]'); if (!t || busy) return;
    if (t.dataset.show) { show = t.dataset.show; history.replaceState(null, '', '#' + show); render(); return; }
    var a = t.dataset.act;
    if (a === 'lock') save({lock: +t.dataset.k}, t.dataset.k + '단계로 고정했어요. 두 편 모두 이 단계를 써요.');
    if (a === 'unlock') save({lock: null}, '고정을 풀었어요. 날짜에 따라 단계가 바뀌어요.');
    if (a === 'mode') save({set_mode: t.dataset.k}, t.dataset.k === 'auto' ? '날씨에 맞춰 고르게 했어요.' : '직접 고르기로 바꿨어요. 쓸 배경을 눌러 주세요.');
    if (a === 'pick') save({set_mode: 'manual', set_pick: t.dataset.k}, WX[t.dataset.k].t + ' 배경을 쓰게 했어요.');
    if (a === 'pic') pickFile(t.dataset.kind, t.dataset.slot);
  });
  document.addEventListener('input', function (e) { if (e.target.form && e.target.form.id === 'conf') calc(); });
  document.addEventListener('submit', function (e) {
    if (e.target.id !== 'conf') return;
    e.preventDefault();
    var f = e.target;
    save({start: f.start.value, period: {n: +f.n.value, unit: f.unit.value}}, '기간을 저장했어요. 두 편 모두 이 기간을 써요.');
  });
  load();
})();
