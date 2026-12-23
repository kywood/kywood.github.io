/* 일일 보고 기사 공유: 기사 하나의 주소(/hub/daily/s/<날짜>/<섹션>-<이름표>)를 만들어 보낸다.
 * - scrap.js 가 항목 줄과 스크랩 목록의 "공유" 버튼에서 dailyShareItem 을 부른다. 이 파일을 먼저 불러온다.
 * - 이름표(idOf)는 서버(lib/share.js)도 같이 쓴다. 바꾸면 이미 보낸 주소가 열리지 않는다.
 */
(function (root) {
  'use strict';
  var SITE = 'https://wood-hub.pages.dev';

  // 섹션 번호 + 제목의 짧은 해시(FNV-1a 두 벌). 같은 저장소가 두 랭킹에 있어도 갈린다.
  function idOf(cat, title) {
    var t = String(title).replace(/\s+/g, ' ').trim().slice(0, 500), a = 0x811c9dc5, b = 0x01000193;
    for (var i = 0; i < t.length; i++) {
      var c = t.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b ^ c, 2246822519);
    }
    return cat + '-' + (a >>> 0).toString(36) + (b >>> 0).toString(36);
  }
  // 옛 주소(kywood.github.io)에는 서버가 없으므로 새 사이트 주소로 보낸다.
  function urlOf(it, origin) {
    return (/\/\/kywood\.github\.io$/.test(origin) ? SITE : origin) + '/hub/daily/s/' + it.date + '/' + idOf(it.cat, it.title);
  }

  root.dailyShare = {idOf: idOf, urlOf: urlOf};
  // 휴대폰은 기기 공유창, PC는 주소 복사(bot.js 의 hubShare)
  root.dailyShareItem = function (it) {
    root.hubShare({title: it.title, text: it.title, url: urlOf(it, root.location.origin)});
  };
})(typeof window !== 'undefined' ? window : globalThis);
