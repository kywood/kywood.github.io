// 기사 한 건 공유: 주소(hub/daily/share.js)와 받는 사람 페이지(functions/hub/daily/s/)
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import '../hub/daily/share.js';
import {parseItems} from '../lib/share.js';
import {onRequestGet} from '../functions/hub/daily/s/[[path]].js';

const {idOf, urlOf} = globalThis.dailyShare;
const ORIGIN = 'https://wood-hub.pages.dev';
const MD = `# 일일 보고 — 2026-12-23 (수)

## [1] AI 주요 소식

1. **새 모델 <A> 출시 — 가격은 "동결"**

모델 A가 나왔습니다. [발표문](https://a.example/post?x=1&y=2)도 있습니다.

왜 중요한가: 값이 그대로입니다.

https://a.example/news

2. **둘째 소식**

둘째 설명입니다.

## [4] GitHub 랭킹 (Trending 일간, 12/23 조회)

1. foo/bar — 도구 모음, 오늘 +10

이점: 시간을 줄입니다.

출처: https://github.com/trending

## [5] Claude Code 스킬/플러그인 랭킹

1. foo/bar — 스킬 모음
2. baz/qux — 다른 스킬

ui-doctor (kywood/ui-doctor): 스타 0개로 변동 없음.
`;
let env;
beforeEach(() => {
  env = {ASSETS: {fetch: async (req) => new URL(req.url).pathname === '/hub/daily/reports/2026-12-23.md' ? new Response(MD) : new Response('no', {status: 404})}};
});
const get = (path) => onRequestGet({request: new Request(ORIGIN + '/hub/daily/s/' + path), env, params: {path: path.split('/')}});
const page = async (cat, title) => (await get('2026-12-23/' + idOf(cat, title))).text();

test('공유 주소는 날짜, 섹션, 제목으로 정해지고 옛 주소에서는 새 사이트를 가리킴', () => {
  const it = {date: '2026-12-23', cat: 4, title: 'foo/bar'};
  assert.match(urlOf(it, ORIGIN), /^https:\/\/wood-hub\.pages\.dev\/hub\/daily\/s\/2026-12-23\/4-[0-9a-z]+$/);
  assert.equal(urlOf(it, 'https://kywood.github.io'), urlOf(it, ORIGIN));
  assert.notEqual(idOf(4, 'foo/bar'), idOf(5, 'foo/bar'));
  assert.equal(idOf(1, ' 둘째 소식 '), idOf(1, '둘째 소식'));
});

test('보고를 항목으로 나눔: 제목, 설명, 링크, 저장소 링크', () => {
  const items = parseItems(MD);
  assert.deepEqual(items.map((x) => [x.cat, x.title]), [[1, '새 모델 <A> 출시'], [1, '둘째 소식'], [4, 'foo/bar'], [5, 'foo/bar'], [5, 'baz/qux']]);
  assert.equal(items[0].section, 'AI 주요 소식');
  assert.deepEqual(items[0].links, ['https://a.example/news']);
  assert.equal(items[2].section, 'GitHub 랭킹');
  assert.deepEqual(items[2].paras, ['도구 모음, 오늘 +10', '이점: 시간을 줄입니다.']);
  assert.deepEqual(items[2].links, ['https://github.com/foo/bar']);
});

test('받는 사람은 그 기사만 봄', async () => {
  const r = await get('2026-12-23/' + idOf(1, '둘째 소식'));
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  const h = await r.text();
  assert.match(h, /<h1>둘째 소식<\/h1>/);
  assert.match(h, /둘째 설명입니다/);
  assert.doesNotMatch(h, /새 모델|foo\/bar|ui-doctor|상황판/);
});

test('같은 저장소가 두 랭킹에 있어도 누른 쪽이 열림', async () => {
  assert.match(await page(4, 'foo/bar'), /도구 모음/);
  assert.match(await page(5, 'foo/bar'), /스킬 모음/);
});

test('미리보기 태그에 제목과 요약, 그림이 들어가고 글자는 안전하게 바뀜', async () => {
  const h = await page(1, '새 모델 <A> 출시');
  assert.match(h, /<meta property="og:title" content="새 모델 &lt;A&gt; 출시">/);
  assert.match(h, /<meta property="og:description" content="가격은 &quot;동결&quot; 모델 A가 나왔습니다\. 발표문도 있습니다\.">/);
  assert.match(h, /<meta property="og:image" content="https:\/\/wood-hub\.pages\.dev\/hub\/daily\/og\.png">/);
  assert.match(h, /<a href="https:\/\/a\.example\/post\?x=1&amp;y=2"[^>]*>발표문<\/a>/);
  assert.doesNotMatch(h, /<A>|<script/);
});

test('없는 기사, 없는 날짜, 이상한 주소는 안내와 함께 404', async () => {
  for (const p of ['2026-12-23/1-zzz', '2026-12-01/1-zzz', '2026-12-23', '../../x', '2026-12-23/1-zzz/more']) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    assert.match(await r.text(), /기사를 찾지 못했어요/);
  }
});
