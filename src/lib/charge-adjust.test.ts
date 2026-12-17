import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adjustLines, adjustable, cleanAmount, totalOf, waived } from './charge-adjust.ts';

test('adjustLines: edited → new amount with was; removed → listed apart; others untouched', () => {
  const lines = [{ label: 'Damage waiver', amount: 55, item: 'waiver' }, { label: 'Pet fee', amount: 250, item: 'pet' }, { label: 'X', amount: 10 }];
  assert.deepEqual(adjustLines(lines, null).lines, lines);
  const r = adjustLines(lines, { pet: 0, waiver: 40 });
  assert.deepEqual(r.lines, [{ label: 'Damage waiver', amount: 40, item: 'waiver', was: 55 }, { label: 'X', amount: 10 }]);
  assert.deepEqual(r.removed.map(l => l.item), ['pet']);
  // pets (older rows) is the pet item
  assert.equal(adjustLines([{ label: 'Pet', amount: 100, item: 'pets' }], { pet: 0 }).lines.length, 0);
  // same amount → no was
  assert.equal(adjustLines(lines, { waiver: 55 }).lines[0]!.was, undefined);
  assert.equal(totalOf(r.lines), 50);
});

test('cleanAmount / adjustable / waived', () => {
  assert.equal(cleanAmount('$1,250.555'), 1250.56);
  assert.equal(cleanAmount(0), 0);
  assert.equal(cleanAmount(-1), null);
  assert.equal(cleanAmount(5001), null);
  assert.equal(cleanAmount('abc'), null);
  assert.ok(adjustable('pet') && adjustable('pets') && adjustable('deposit'));
  assert.ok(!adjustable('other') && !adjustable('checkin') && !adjustable(null));
  assert.ok(waived({ pet: 0 }, 'pets'));
  assert.ok(!waived({ pet: 10 }, 'pet'));
});
