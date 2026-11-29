import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromShort, shortGuest } from './guest-link.ts';

const KEY = btoa('k'.repeat(32));
test('shortGuest: a short code goes back to its stay, a changed one goes nowhere', async () => {
  const code = await shortGuest(KEY, '51234567');
  assert.match(code, /^[0-9a-z]+[A-Za-z0-9_-]{8}$/);
  assert.ok(code.length <= 14);
  assert.equal(await fromShort(KEY, code), '51234567');
  const bad = code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A');
  assert.equal(await fromShort(KEY, bad), null);
  assert.equal(await fromShort(KEY, 'nonsense'), null);
});
