/* 일일 보고 읽어주기: 구글 AI 목소리(Chirp 3 HD) 재생기.
 * 서버 /api/tts가 조각(1000자 이하)마다 mp3를 만들어 준다(처음 한 번만 만들고 그 뒤엔 저장된 소리).
 * 글은 조각으로 나눠 차례로 받아 틀고, 다음 조각은 미리 받아 둔다. 실패하면 onFail로 남은 글을 넘겨
 * 페이지가 기기 목소리로 이어 읽게 한다. 키는 서버에만 있고 이 파일엔 비밀이 없다.
 */
(function (root) {
  'use strict';
  var MAX = 900;               // 조각 길이(서버 한도 1000자보다 여유 있게)
  var SEC_PER_CHAR = 0.17;     // 받은 소리가 없을 때 쓰는 어림(한국어 1초에 6자쯤)
  var SILENT = 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYwLjE2LjEwMAAAAAAAAAAAAAAA/+M4wAAAAAAAAAAAAEluZm8AAAAPAAAABAAAAfgAkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKStra2tra2tra2tra2tra2tra2tra2tra2ttvb29vb29vb29vb29vb29vb29vb29vb29v/////////////////////////////////AAAAAExhdmM2MC4zMQAAAAAAAAAAAAAAACQDoAAAAAAAAAH4QRrVIQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/+MYxAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxDsAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxHYAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxLEAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV';
  var VOICES = [['f2', '여자 · 밝음'], ['f1', '여자 · 또렷함'], ['m1', '남자 · 차분함'], ['m2', '남자 · 낮음']];

  // 문장 단위로 MAX자 이하 조각을 만든다. 같은 글은 늘 같은 조각이 되어 서버 저장분을 다시 쓴다.
  function chunks(text) {
    var parts = String(text).match(/[^.!?…。]+[.!?…。]*/g) || [];
    var out = [], buf = '';
    parts.forEach(function (p) {
      p = p.replace(/\s+/g, ' ').trim();
      while (p.length > MAX) {
        var cut = p.lastIndexOf(' ', MAX); if (cut < MAX / 3) cut = MAX;
        if (buf) { out.push(buf); buf = ''; }
        out.push(p.slice(0, cut).trim()); p = p.slice(cut).trim();
      }
      if (!p) return;
      if (buf && buf.length + 1 + p.length > MAX) { out.push(buf); buf = p; } else buf = buf ? buf + ' ' + p : p;
    });
    if (buf) out.push(buf);
    return out;
  }

  var available = typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && location.hostname !== 'kywood.github.io';

  function Player(ui) {
    this.ui = ui;            // {onState(s), onFail(restText, message), onEnd()}
    this.audio = null;
    this.urls = {};          // voice|text → blob URL (이 화면에 있는 동안)
    this.reset();
  }
  Player.prototype.reset = function () {
    this.list = []; this.total = 0; this.marks = []; this.idx = 0; this.token = 0;
    this.playing = false; this.paused = false; this.waiting = false; this.durs = {};
  };
  Player.prototype.el = function () {
    if (this.audio) return this.audio;
    var a = this.audio = new Audio(), self = this;
    a.preload = 'auto';
    a.addEventListener('ended', function () { if (self.playing && a.src.indexOf('blob:') === 0) self.next(); });
    a.addEventListener('timeupdate', function () { self.emit(); });
    a.addEventListener('loadedmetadata', function () { if (a.src.indexOf('blob:') === 0 && isFinite(a.duration)) self.durs[self.idx] = a.duration; });
    // 이어폰 빼기·전화처럼 밖에서 멈춘 경우만 일시정지로 본다. 조각을 바꿀 때 나는 pause는 currentTime이 0이라 거른다.
    a.addEventListener('pause', function () { if (self.playing && !self.waiting && !a.ended && a.currentTime > 0 && a.src.indexOf('blob:') === 0 && !self.paused) { self.paused = true; self.emit(); } });
    a.addEventListener('play', function () { if (self.paused) { self.paused = false; self.emit(); } });
    return a;
  };
  // segments: [{text, mark}] — mark가 있으면 그 조각 시작에 섹션 눈금을 단다.
  Player.prototype.start = function (segments, opts) {
    this.stop(true);
    var self = this, pos = 0;
    this.voice = opts.voice; this.rate = opts.rate || 1; this.label = opts.label || '보고';
    segments.forEach(function (s) {
      chunks(s.text).forEach(function (t, k) {
        if (k === 0 && s.mark) self.marks.push({at: pos, name: s.mark});
        self.list.push({text: t, start: pos, n: t.length, name: s.mark || ''});
        pos += t.length;
      });
    });
    this.total = pos;
    if (!this.list.length) return false;
    this.playing = true;
    var a = this.el();
    // 휴대폰은 누른 순간에 소리를 한 번 틀어야 그 뒤 비동기 재생이 허락된다.
    a.src = SILENT; a.playbackRate = this.rate; a.play().catch(function () {});
    this.media();
    this.playAt(0, 0);
    return true;
  };
  Player.prototype.fetchChunk = function (i, retried) {
    var c = this.list[i], key = this.voice + '|' + c.text, self = this;
    if (this.urls[key]) return Promise.resolve(this.urls[key]);
    if (c.p) return c.p;
    c.p = fetch('/api/tts', {method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'}, body: JSON.stringify({text: c.text, voice: this.voice})})
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return {r: r, j: j}; }); })
      .then(function (x) {
        if (x.r.status === 401 && !retried && root.hubUnlock) {
          c.p = null;
          return root.hubUnlock().then(function (ok) { if (ok) return self.fetchChunk(i, true); throw new Error('암호를 넣지 않아 기기 목소리로 읽어요.'); });
        }
        if (!x.r.ok || !x.j.audio) throw new Error((x.j.error && x.j.error.message) || 'AI 목소리를 받지 못했어요.');
        return fetch('data:audio/mpeg;base64,' + x.j.audio).then(function (r) { return r.blob(); }).then(function (b) {
          return (self.urls[key] = URL.createObjectURL(b));
        });
      });
    c.p.catch(function () { c.p = null; });
    return c.p;
  };
  Player.prototype.playAt = function (i, frac) {
    var self = this, tok = ++this.token, a = this.el();
    this.idx = i; this.waiting = true; this.emit();
    this.fetchChunk(i).then(function (url) {
      if (tok !== self.token || !self.playing) return;
      self.waiting = false;
      a.src = url; a.playbackRate = self.rate;
      if (frac > 0) a.addEventListener('loadedmetadata', function f() { a.removeEventListener('loadedmetadata', f); a.currentTime = frac * a.duration; });
      if (!self.paused) a.play().catch(function () { self.paused = true; self.emit(); });
      self.emit();
      if (i + 1 < self.list.length) self.fetchChunk(i + 1).catch(function () {});
    }, function (e) {
      if (tok !== self.token || !self.playing) return;
      var rest = self.list.slice(i).map(function (c) { return c.text; }).join(' ');
      self.stop(true);
      self.ui.onFail(rest, e && e.message);
    });
  };
  Player.prototype.next = function () {
    if (this.idx + 1 < this.list.length) this.playAt(this.idx + 1, 0);
    else { this.stop(true); this.ui.onEnd(); }
  };
  Player.prototype.toggle = function () {
    if (!this.playing) return;
    var a = this.el();
    if (this.paused) { this.paused = false; if (!this.waiting) a.play().catch(function () {}); }
    else { this.paused = true; a.pause(); }
    this.emit();
  };
  Player.prototype.stop = function (quiet) {
    this.token++;
    if (this.audio) { this.audio.pause(); this.audio.removeAttribute('src'); try { this.audio.load(); } catch (e) {} }
    var was = this.playing;
    this.reset();
    if (was && !quiet) this.emit();
    if (root.navigator && navigator.mediaSession) try { navigator.mediaSession.playbackState = 'none'; } catch (e) {}
  };
  Player.prototype.setRate = function (r) { this.rate = r; if (this.audio) this.audio.playbackRate = r; this.emit(); };
  // 막대의 비율(0~1)로 옮긴다.
  Player.prototype.seek = function (f) {
    if (!this.playing || !this.list.length) return;
    var at = Math.max(0, Math.min(this.total - 1, f * this.total)), i = 0;
    while (i + 1 < this.list.length && this.list[i + 1].start <= at) i++;
    var c = this.list[i];
    if (i === this.idx && !this.waiting && this.audio && isFinite(this.audio.duration)) { this.audio.currentTime = (at - c.start) / c.n * this.audio.duration; return; }
    this.playAt(i, (at - c.start) / c.n);
  };
  Player.prototype.secPerChar = function () {
    var s = 0, n = 0, self = this;
    Object.keys(this.durs).forEach(function (i) { if (self.list[i]) { s += self.durs[i]; n += self.list[i].n; } });
    return n > 200 ? s / n : SEC_PER_CHAR;
  };
  Player.prototype.state = function () {
    var a = this.audio, c = this.list[this.idx], pos = 0;
    if (c) {
      pos = c.start;
      if (!this.waiting && a && isFinite(a.duration) && a.duration > 0) pos += Math.min(1, a.currentTime / a.duration) * c.n;
    }
    var spc = this.secPerChar() / (this.rate || 1), sec = null;
    for (var k = 0; k < this.marks.length; k++) if (this.marks[k].at <= pos) sec = this.marks[k].name;
    return {
      playing: this.playing, paused: this.paused, waiting: this.waiting, label: this.label, section: sec,
      first: this.waiting && !Object.keys(this.durs).length,
      frac: this.total ? pos / this.total : 0, now: pos * spc, end: this.total * spc,
      marks: this.marks.map(function (m) { return m.at / (this.total || 1); }, this)
    };
  };
  Player.prototype.emit = function () {
    var s = this.state();
    if (root.navigator && navigator.mediaSession && this.playing) try { navigator.mediaSession.playbackState = s.paused ? 'paused' : 'playing'; } catch (e) {}
    this.ui.onState(s);
  };
  // 잠금 화면·이어폰 버튼
  Player.prototype.media = function () {
    var ms = root.navigator && navigator.mediaSession, self = this;
    if (!ms) return;
    try {
      ms.metadata = new MediaMetadata({title: this.label, artist: '일일 보고'});
      ms.setActionHandler('play', function () { if (self.paused) self.toggle(); });
      ms.setActionHandler('pause', function () { if (!self.paused) self.toggle(); });
      ms.setActionHandler('stop', function () { self.stop(); });
      ms.setActionHandler('nexttrack', function () { if (self.playing && self.idx + 1 < self.list.length) self.playAt(self.idx + 1, 0); });
      ms.setActionHandler('previoustrack', function () { if (self.playing) self.playAt(Math.max(0, self.idx - 1), 0); });
    } catch (e) {}
  };

  root.dailyListen = {available: available, voices: VOICES, chunks: chunks, Player: Player, MAX: MAX};
})(typeof window !== 'undefined' ? window : globalThis);
