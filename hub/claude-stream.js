/* Claude 스트리밍 응답을 메시지 하나로 모은다. 논문 분석(papers/papers.js)과 공부 주제(study/topics.js)가 같이 쓴다.
 * - hubClaude.stream(body, opt): opt = {signal, onBlock(block, phase, len), key}. key를 주면 Anthropic에 바로, 안 주면 서버(/api/claude)로 보낸다.
 * - 돌려받은 content는 다음 요청에 그대로 다시 보내야 한다. 한 글자라도 바뀌면 thinking 서명이 맞지 않아 400 오류가 난다.
 * - 도구 입력이 깨져서 왔으면 msg.broken이 true다. 이때는 content를 쓰지 않는다.
 * - hubClaude.usd(usage): 쓴 돈(달러).
 */
(function (root) {
  'use strict';
  var PRICE = {in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5, search: 0.01}; // claude-opus-5-5, 달러/100만 토큰, 검색은 회당
  var CUT = '연결이 중간에 끊겼어요. 화면을 켜 둔 채로 다시 해 주세요.';
  var net = function (e) { throw e && e.name === 'AbortError' ? e : new Error(CUT); };

  async function fail(r, key) {
    var j = await r.json().catch(function () { return null; }), er = (j && j.error) || {};
    if (!key && /^hub_/.test(er.type)) return new Error(er.message); // 암호·하루 한도·서버 설정 문제는 서버 문구 그대로
    return new Error(key && r.status === 401 ? 'Claude API 키가 맞지 않아요. "키 설정"에서 다시 넣어 주세요.'
      : r.status === 429 ? '요청이 많아 잠시 막혔어요. 조금 뒤에 다시 해 주세요.'
      : r.status >= 500 ? 'Claude 서버가 바빠요. 조금 뒤에 다시 해 주세요.'
      : er.message || 'HTTP ' + r.status);
  }

  async function stream(body, opt) {
    var onBlock = opt.onBlock || function () {};
    var headers = {'content-type': 'application/json', 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01'};
    if (opt.key) { headers['x-api-key'] = opt.key; headers['anthropic-dangerous-direct-browser-access'] = 'true'; }
    var r = await fetch(opt.key ? 'https://api.anthropic.com/v1/messages' : '/api/claude', {
      method: 'POST', signal: opt.signal, headers: headers, body: JSON.stringify(Object.assign({stream: true}, body))
    }).catch(net);
    if (!r.ok) throw await fail(r, opt.key);

    var msg = null, blocks = [], part = {}, buf = '', broken = false;
    var handle = function (ev) {
      var b = blocks[ev.index], d = ev.delta;
      if (ev.type === 'message_start') msg = ev.message;
      else if (ev.type === 'content_block_start') {
        b = blocks[ev.index] = ev.content_block;
        if (/tool_use$/.test(b.type)) part[ev.index] = '';
        onBlock(b, 'start', 0);
      } else if (ev.type === 'content_block_delta' && b) {
        if (d.type === 'text_delta') b.text = (b.text || '') + d.text;
        else if (d.type === 'input_json_delta') { part[ev.index] += d.partial_json; onBlock(b, 'delta', part[ev.index].length); }
        else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking;
        else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature;
        else if (d.type === 'citations_delta') (b.citations = b.citations || []).push(d.citation);
      } else if (ev.type === 'content_block_stop' && b) {
        // 조각이 안 온 입력은 content_block_start에 이미 다 들어 있다(코드 실행 안에서 부른 검색). 지우면 다음 요청이 서명 오류로 막힌다.
        if (part[ev.index]) { try { b.input = JSON.parse(part[ev.index]); } catch (e) { b.input = {}; broken = true; } }
        onBlock(b, 'stop', 0);
      } else if (ev.type === 'message_delta' && msg) { Object.assign(msg, d); msg.usage = Object.assign({}, msg.usage, ev.usage); }
      else if (ev.type === 'error') throw new Error((ev.error && ev.error.message) || '스트림 오류');
    };
    var reader = r.body.getReader(), dec = new TextDecoder();
    for (;;) {
      var chunk = await reader.read().catch(net);
      if (chunk.done) break;
      buf += dec.decode(chunk.value, {stream: true});
      for (var cut; (cut = buf.indexOf('\n\n')) >= 0;) {
        var data = buf.slice(0, cut).split('\n').filter(function (l) { return l.indexOf('data:') === 0; }).map(function (l) { return l.slice(5).trim(); }).join('');
        buf = buf.slice(cut + 2);
        if (data) handle(JSON.parse(data));
      }
    }
    if (!msg || !msg.stop_reason) throw new Error(CUT);
    msg.content = blocks.filter(Boolean);
    msg.broken = broken;
    return msg;
  }

  function usd(u) {
    return u ? ((u.input_tokens || 0) * PRICE.in + (u.output_tokens || 0) * PRICE.out + (u.cache_read_input_tokens || 0) * PRICE.cacheRead + (u.cache_creation_input_tokens || 0) * PRICE.cacheWrite) / 1e6 +
      ((u.server_tool_use && u.server_tool_use.web_search_requests) || 0) * PRICE.search : 0;
  }

  root.hubClaude = {stream: stream, usd: usd};
})(typeof window === 'undefined' ? globalThis : window);
