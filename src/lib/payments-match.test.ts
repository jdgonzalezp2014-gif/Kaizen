import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chargeBadge, conflicts, conflictText, paymentBadge } from './payments-match.ts';

// Tiffani McCain, 2026-12-10: pet fee inside a held payment (with the deposit); the sweep's RC request still open.
const tiffani = { id: 'cs_1', reservationId: 'R1', status: 'held', livemode: true,
  lines: [{ item: 'deposit', label: 'Security deposit', amount: 350, hold: true }, { item: 'pet', label: 'Pet fee', amount: 150 }] };
const rcPet = { id: '24', reservationId: 'R1', claimId: '45', item: 'pet', label: 'Pet fee', amount: 150, status: 'pending', method: 'rc' };

test('a held payment covers its charges: the open request for the same kind is already paid', () => {
  const c = conflicts([tiffani], [rcPet]);
  assert.equal(c.length, 1);
  assert.deepEqual({ kind: c[0]!.kind, chargeId: c[0]!.chargeId, paidBy: c[0]!.paidBy }, { kind: 'already-paid', chargeId: '24', paidBy: 'cs_1' });
  assert.match(conflictText(c[0]!), /already paid it by card/);
});

test('the deposit hold alone covers nothing; another stay, a test payment or a released hold do not match', () => {
  const onlyHold = { ...tiffani, lines: [tiffani.lines[0]!] };
  assert.equal(conflicts([onlyHold], [rcPet]).length, 0);
  assert.equal(conflicts([{ ...tiffani, reservationId: 'R2' }], [rcPet]).length, 0);
  assert.equal(conflicts([{ ...tiffani, livemode: false }], [rcPet]).length, 0);
  assert.equal(conflicts([{ ...tiffani, status: 'released' }], [rcPet]).length, 0);
  assert.equal(conflicts([tiffani], [{ ...rcPet, status: 'cancelled' }]).length, 0);
});

test('a card link paid is its own guest_payments row: same money, not twice', () => {
  const own = { id: 'cs_2', reservationId: 'R1', status: 'paid', livemode: true, claimId: '50', lines: [{ item: 'parking', label: 'Parking', amount: 30 }] };
  const charge = { id: '30', reservationId: 'R1', claimId: '50', item: 'parking', label: 'Parking', amount: 30, status: 'paid', method: 'card' };
  assert.equal(conflicts([own], [charge]).length, 0);
});

test('an Airbnb request marked received and a card payment for the same kind: paid twice', () => {
  const c = conflicts([tiffani], [{ ...rcPet, status: 'paid' }]);
  assert.equal(c.length, 1);
  assert.equal(c[0]!.kind, 'paid-twice');
  assert.match(conflictText(c[0]!), /refund one/);
});

test('a check-in bill request (several kinds) is left to the check-in flow; "pets" is the pet kind', () => {
  assert.equal(conflicts([tiffani], [{ ...rcPet, item: 'checkin', label: 'Damage waiver + Pet fee' }]).length, 0);
  assert.equal(conflicts([tiffani], [{ ...rcPet, item: 'pets' }]).length, 1);
});

test('badges: colour, icon and word together', () => {
  assert.deepEqual(paymentBadge('held'), { tone: 'info', icon: 'clock', word: 'Held on card' });
  assert.equal(paymentBadge('held', true).word, 'Hold lapsed');
  assert.equal(paymentBadge('paid').tone, 'ok');
  assert.equal(chargeBadge('pending').tone, 'attn');
  assert.deepEqual(chargeBadge('cancelled'), { tone: 'off', icon: 'ban', word: 'Cancelled' });
});
