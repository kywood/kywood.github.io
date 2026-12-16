// 공부 목록(index.json)의 단계 이름이 강의 페이지의 체크 단계와 같은지 본다. 다르면 목록 진도가 틀린다.  실행: node --test test/
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const list = JSON.parse(readFileSync(new URL('../hub/study/index.json', import.meta.url), 'utf8'));

test('공부 목록의 강의마다 페이지가 있고 주차·단계가 맞다', () => {
  for (const c of list) {
    assert.match(c.id, /^[a-z0-9-]{1,40}$/);
    const html = readFileSync(new URL(`../hub/study/${c.id}/index.html`, import.meta.url), 'utf8');
    assert.match(html, new RegExp(`data-course="${c.id}"`));
    for (const w of c.weeks) {
      const sec = html.split(`<section data-week="${w.n}"`)[1];
      assert.ok(sec, `${c.id} ${w.n}주차 칸이 없어요`);
      const body = sec.split('</section>')[0];
      const steps = [...body.matchAll(/data-step="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(steps, w.steps || [], `${c.id} ${w.n}주차 단계가 index.json과 달라요`);
      for (const s of steps) assert.match(s, /^[a-z0-9-]{1,40}$/);
    }
  }
});

test('메뉴에 공부 링크가 있다', () => {
  for (const p of ['../hub/index.html', '../hub/papers/index.html']) {
    assert.match(readFileSync(new URL(p, import.meta.url), 'utf8'), />공부<\/a>/);
  }
});
