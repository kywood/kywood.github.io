/* 상단 메뉴의 "게임 스튜디오". 방송국 링크 뒤에 버튼을 넣고, 누르면 게임별 개발 페이지 링크를 펼친다.
 * 게임 더하기: GAMES에 한 줄. 개발 페이지 주소가 나오면 url만 채운다(비어 있으면 "준비 중"). */
var GAMES = [
  {name: '스피너 대장간', url: 'https://claude.ai/artifact/7d87ANtUS6NjyWS57QBXCp'},
  {name: '야구', url: ''}
];

function gameItem(g) {
  return g.url
    ? '<a href="' + g.url + '" target="_blank" rel="noopener" aria-label="' + g.name + ' 개발 페이지, 새 탭">' + g.name + '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg></a>'
    : '<span>' + g.name + '<small>개발 페이지 준비 중</small></span>';
}

(function () {
  var after = document.querySelector('header nav a[href$="broadcast/"]');
  if (!after) return;
  // 메뉴가 하나 늘어도 PC에서 한 줄에 들어가게 좌우 여백을 줄인다.
  document.head.insertAdjacentHTML('beforeend', '<style>' +
    '@media(min-width:641px){header nav a,#gamesBtn{padding:0 8px}}@media(max-width:640px){#gamesBtn{padding:0 11px}}' +
    '#gamesBtn{flex:none;color:var(--muted);background:none;border:0;min-height:44px;display:inline-flex;align-items:center;gap:5px;font:inherit;font-weight:600;border-radius:8px;white-space:nowrap;cursor:pointer}' +
    '#gamesBtn:hover,#gamesBtn[aria-expanded=true]{color:var(--ink)}#gamesBtn[aria-expanded=true]{background:var(--zone)}#gamesBtn[aria-expanded=true] svg{transform:rotate(180deg)}' +
    '#games{position:fixed;inset:auto;margin:0;padding:6px;width:280px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--ink);box-shadow:0 10px 28px rgba(8,12,28,.16)}' +
    '#games>*{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;padding:0 12px;border-radius:8px;font-weight:600;color:var(--ink);text-decoration:none}' +
    '#games>a:hover{background:var(--zone)}#games>span{color:var(--muted)}#games small{font-size:13px;font-weight:500}</style>');
  after.insertAdjacentHTML('afterend', '<button type="button" id="gamesBtn" popovertarget="games" aria-expanded="false">게임 스튜디오<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg></button>');
  // 메뉴 줄은 옆으로 밀리는 칸이라 안에 두면 잘린다. popover로 화면 맨 위에 띄운다.
  document.body.insertAdjacentHTML('beforeend', '<div id="games" popover>' + GAMES.map(gameItem).join('') + '</div>');
  var btn = document.getElementById('gamesBtn'), list = document.getElementById('games');
  list.addEventListener('beforetoggle', function (e) {
    if (e.newState !== 'open') return;
    btn.scrollIntoView({block: 'nearest', inline: 'nearest'});
    var r = btn.getBoundingClientRect();
    list.style.top = r.bottom + 6 + 'px';
    list.style.left = Math.max(16, Math.min(r.left, innerWidth - 296)) + 'px';
  });
  list.addEventListener('toggle', function (e) { btn.setAttribute('aria-expanded', e.newState === 'open'); });
  addEventListener('resize', function () { list.hidePopover(); });
})();
