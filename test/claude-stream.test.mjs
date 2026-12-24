// Claude 스트리밍 공통 코드(hub/claude-stream.js). 논문 분석과 공부 주제가 같이 쓴다.  실행: node --test test/
import {test} from 'node:test';
import assert from 'node:assert/strict';
import '../hub/claude-stream.js';

const res = (list) => new Response(list.map((e) => 'event: x\ndata: ' + JSON.stringify(e) + '\n\n').join(''));
const start = {type: 'message_start', message: {role: 'assistant', usage: {input_tokens: 10}}};
const end = (stop_reason = 'end_turn') => ({type: 'message_delta', delta: {stop_reason}, usage: {output_tokens: 5}});
const block = (index, content_block, ...deltas) => [{type: 'content_block_start', index, content_block}, ...deltas.map((delta) => ({type: 'content_block_delta', index, delta})), {type: 'content_block_stop', index}];
async function run(reply, opt = {}) {
  let req;
  globalThis.fetch = async (url, i) => { req = {url, headers: i.headers, body: JSON.parse(i.body)}; if (reply instanceof Error) throw reply; return reply; };
  try { return {msg: await globalThis.hubClaude.stream({model: 'm'}, opt), req}; } catch (e) { return {error: e, req}; }
}

test('조각 없이 한 번에 온 검색 입력을 지우지 않는다', async () => {
  // 코드 실행 안에서 부른 검색은 input_json_delta 없이 content_block_start에 다 들어 온다.
  const search = {type: 'server_tool_use', id: 's1', name: 'web_search', input: {query: 'A2A'}, caller: {type: 'code_execution_20260120', tool_id: 'c1'}};
  const {msg} = await run(res([start, ...block(0, search), end('pause_turn')]));
  assert.deepEqual(msg.content, [search]);
  assert.equal(msg.broken, false);
});

test('조각으로 온 생각, 글, 인용, 도구 입력을 하나로 모은다', async () => {
  const seen = [];
  const {msg} = await run(res([start,
    ...block(0, {type: 'thinking', thinking: '', signature: ''}, {type: 'thinking_delta', thinking: '음'}, {type: 'signature_delta', signature: 'sig'}),
    ...block(1, {type: 'text', text: ''}, {type: 'text_delta', text: '안'}, {type: 'text_delta', text: '녕'}, {type: 'citations_delta', citation: {url: 'u'}}),
    ...block(2, {type: 'tool_use', id: 't', name: 'save', input: {}}, {type: 'input_json_delta', partial_json: '{"a"'}, {type: 'input_json_delta', partial_json: ':1}'}),
    end('tool_use')]), {onBlock: (b, phase, n) => seen.push(b.type + ' ' + phase + ' ' + n)});
  assert.deepEqual(msg.content, [{type: 'thinking', thinking: '음', signature: 'sig'}, {type: 'text', text: '안녕', citations: [{url: 'u'}]}, {type: 'tool_use', id: 't', name: 'save', input: {a: 1}}]);
  assert.equal(msg.stop_reason, 'tool_use');
  assert.deepEqual(msg.usage, {input_tokens: 10, output_tokens: 5});
  assert.ok(seen.includes('tool_use delta 7'));
});

test('도구 입력이 깨져서 오면 broken으로 알린다', async () => {
  const {msg} = await run(res([start, ...block(0, {type: 'tool_use', id: 't', name: 'save', input: {}}, {type: 'input_json_delta', partial_json: '{"a":'}), end('tool_use')]));
  assert.equal(msg.broken, true);
});

test('키가 없으면 서버로, 있으면 Anthropic에 바로 보낸다', async () => {
  const a = (await run(res([start, end()]))).req, b = (await run(res([start, end()]), {key: 'k-1'})).req;
  assert.equal(a.url, '/api/claude');
  assert.equal(a.headers['x-api-key'], undefined);
  assert.deepEqual(a.body, {stream: true, model: 'm'});
  assert.equal(b.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(b.headers['x-api-key'], 'k-1');
});

test('끊김과 오류를 쉬운 말로 알려 주고, 멈춤은 그대로 넘긴다', async () => {
  const bad = (status, type, message) => new Response(JSON.stringify({error: {type, message}}), {status});
  assert.match((await run(res([start]))).error.message, /끊겼어요/);
  assert.match((await run(new TypeError('Failed to fetch'))).error.message, /끊겼어요/);
  assert.equal((await run(Object.assign(new Error('x'), {name: 'AbortError'}))).error.name, 'AbortError');
  assert.equal((await run(bad(429, 'hub_limit', '오늘 한도'))).error.message, '오늘 한도');
  assert.match((await run(bad(429, 'rate_limit_error', 'x'))).error.message, /잠시 막혔어요/);
  assert.match((await run(bad(529, 'overloaded_error', 'x'))).error.message, /바빠요/);
  assert.match((await run(bad(401, 'authentication_error', 'x'), {key: 'k'})).error.message, /키가 맞지 않아요/);
  assert.equal((await run(bad(400, 'invalid_request_error', '모양'))).error.message, '모양');
});

test('요금을 단가대로 센다', () => {
  assert.equal(globalThis.hubClaude.usd(null), 0);
  const u = {input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6, server_tool_use: {web_search_requests: 2}};
  assert.ok(Math.abs(globalThis.hubClaude.usd(u) - (4 + 20 + 0.2 + 5 + 0.02)) < 1e-9);
});
