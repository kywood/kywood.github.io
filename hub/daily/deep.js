/* 일일 보고 심화: 저장소 항목 아래에 "개발자가 어떻게 쓸 수 있는지" 소개를 펼친다.
 * - 저장된 글은 누구나 보고(GET /api/deep), 없으면 서버가 저장소 설명서를 읽고 쓴다(POST, 기기 암호 필요).
 * - scrap.js 가 항목 버튼 줄을 그릴 때마다 dailyDeep.attach(li, row, 저장소 이름)를 부른다. index.html 에서 scrap.js 보다 먼저 불러온다.
 */
(function (root) {
  'use strict';
  var ICON = '<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6"/><path d="m10.5 10.5 3.5 3.5M7 5.2v3.6M5.2 7h3.6"/></svg>';
  var states = new WeakMap(); // 항목(li) -> {open, busy, deep, error, draw}. 버튼 줄이 다시 그려져도 남는다

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function button(text, fn, cls) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }

  async function api(method, repo, ask) {
    var r;
    try {
      r = method === 'GET' ? await fetch('/api/deep?repo=' + encodeURIComponent(repo))
        : await fetch('/api/deep', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({repo: repo})});
    } catch (e) { throw new Error('서버에 닿지 못했어요. 인터넷 연결을 확인해 주세요.'); }
    var j = await r.json().catch(function () { return null; });
    if (r.ok && j) return j.deep;
    if (j && j.error && j.error.type === 'hub_locked') {
      if (ask && root.hubUnlock && await root.hubUnlock()) return api(method, repo, false);
      throw new Error('아직 아무도 열어 보지 않은 항목이에요. 이 기기에서 암호를 넣으면 새로 쓸 수 있어요.');
    }
    throw new Error((j && j.error && j.error.message) || '서버가 답하지 않았어요 (HTTP ' + r.status + ').');
  }
  async function load(s, repo) {
    if (s.busy || s.deep) return;
    s.busy = 'read'; s.error = ''; s.draw();
    try {
      s.deep = await api('GET', repo);
      if (!s.deep) { s.busy = 'write'; s.draw(); s.deep = await api('POST', repo, true); }
    } catch (e) { s.error = e.message; }
    s.busy = ''; s.draw();
  }

  function part(box, title, text) { box.appendChild(el('h4', '', title)); if (text) box.appendChild(el('p', 'txt', text)); }
  function copyRow(cmd) {
    var c = el('div', 'cmd');
    c.appendChild(el('code', '', cmd));
    var b = button('복사', function () {
      var ok = root.navigator.clipboard ? root.navigator.clipboard.writeText(cmd) : Promise.reject();
      ok.then(function () { b.textContent = '복사됨'; }, function () { b.textContent = '복사 안 됨'; })
        .then(function () { setTimeout(function () { b.textContent = '복사'; }, 2000); });
    });
    b.setAttribute('aria-live', 'polite');
    c.appendChild(b);
    return c;
  }
  function panel(s, retry) {
    var box = el('div', 'deep'), d = s.deep;
    if (d) {
      box.appendChild(el('p', 'one', d.one));
      part(box, '이렇게 쓸 수 있어요');
      var ul = el('ul');
      d.uses.forEach(function (u) { ul.appendChild(el('li', '', u)); });
      box.appendChild(ul);
      part(box, '시작하기', d.start);
      if (d.cmd) box.appendChild(copyRow(d.cmd));
      part(box, '주의할 점', d.care);
      box.appendChild(el('p', 'by', (d.license ? '라이선스 ' + d.license + '. ' : '') + 'Claude가 저장소 설명서를 읽고 쓴 글이라 틀릴 수 있어요.'));
      return box;
    }
    box.classList.add('wait');
    box.setAttribute('role', 'status');
    if (s.error) {
      box.appendChild(el('p', 'one', s.error));
      box.appendChild(button('다시 시도', retry, 'again'));
      return box;
    }
    box.appendChild(el('p', 'one', s.busy === 'write' ? '저장소 설명서를 읽고 쓰는 중이에요.' : '불러오는 중이에요.'));
    var bar = el('div', 'bar'); bar.appendChild(el('i')); box.appendChild(bar);
    if (s.busy === 'write') box.appendChild(el('p', 'by', '처음 한 번만 기다리면 다음부터는 바로 떠요.'));
    return box;
  }

  // li 의 버튼 줄(row) 맨 앞에 심화 버튼을 넣고, 펼친 상태면 줄 바로 아래에 소개를 붙인다
  function attach(li, row, repo) {
    var s = states.get(li) || {};
    states.set(li, s);
    var b = button('', function () { s.open = !s.open; s.draw(); if (s.open) load(s, repo); }, 'dp');
    s.draw = function () {
      li.querySelectorAll('.deep').forEach(function (e) { e.remove(); });
      b.innerHTML = ICON + (s.open ? '심화 접기' : '심화');
      b.setAttribute('aria-expanded', String(!!s.open));
      if (s.open) row.after(panel(s, function () { load(s, repo); }));
    };
    row.insertBefore(b, row.firstChild);
    s.draw();
  }

  root.dailyDeep = {attach: attach};
})(window);
