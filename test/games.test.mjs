import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = vm.createContext({document: {querySelector: () => null}});
vm.runInContext(fs.readFileSync(new URL('../hub/games.js', import.meta.url), 'utf8'), ctx);

test('주소가 없으면 준비 중, 있으면 새 탭 링크', () => {
  assert.match(ctx.gameItem({name: '야구', url: ''}), /^<span>야구<small>개발 페이지 준비 중/);
  assert.match(ctx.gameItem({name: '야구', url: 'https://x.pages.dev/'}), /^<a href="https:\/\/x\.pages\.dev\/" target="_blank" rel="noopener"/);
});

test('게임 주소는 비어 있거나 https', () => {
  for (const g of ctx.GAMES) assert.match(g.url, /^(https:\/\/\S+)?$/);
});
