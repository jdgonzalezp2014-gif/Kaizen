import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureFor, chargesOf, collectedOf, holdEndsOn, holdOf, nextDay, paymentState, periodOf, pickOf, refundable, reminderText, share, tally, typeOf } from './payments-desk.ts';

test('reminder: card link, or the Airbnb request first', () => {
  assert.equal(reminderText({ first: 'Ravi', unit: 'P2-4304', what: 'damage waiver', amount: 60, method: 'rc', link: 'https://x/guest/1.a' }),
    'Hi Ravi, a quick reminder that the damage waiver ($60) for your stay at P2-4304 is still pending. Please accept the payment request we sent you on Airbnb (Resolution Center). You can also pay by card in your online check-in: https://x/guest/1.a Thank you!');
  assert.equal(reminderText({ first: null, unit: null, what: 'security deposit', amount: null, method: 'card', link: null }),
    'Hi, a quick reminder that the security deposit for your stay is still pending. You can complete it in your online check-in. Thank you!');
});

const lines = [{ item: 'waiver', label: 'Damage waiver', amount: 60 }, { item: 'deposit', label: 'Security deposit', amount: 350, hold: true }];

test('charges and hold of a check-in bill', () => {
  assert.equal(chargesOf(lines), 60);
  assert.equal(holdOf(lines), 350);
});

test('refundable: only a captured payment, less what came back', () => {
  assert.equal(refundable({ status: 'paid', amount: 75, refunded: 0 }), 75);
  assert.equal(refundable({ status: 'paid', amount: 75, refunded: 25 }), 50);
  assert.equal(refundable({ status: 'held', amount: 350, refunded: 0 }), 0);
  assert.equal(refundable({ status: 'refunded', amount: 75, refunded: 75 }), 0);
});

test('keeping part of a deposit captures the charges plus what is kept', () => {
  assert.equal(captureFor(lines, 100), 160);
  assert.equal(captureFor(lines, 350), 410);
  assert.equal(captureFor(lines, 351), null);
  assert.equal(captureFor(lines, 0), null);
});

test('a hold ends 7 days after it was made', () => {
  assert.equal(holdEndsOn('2026-11-26T01:59:04Z'), '2026-12-03');
});

test('protection picks', () => {
  const t = tally(['waiver', 'none', 'none', pickOf('deposit'), pickOf(null)]);
  assert.deepEqual(t, { completed: 5, waiver: 1, deposit: 1, none: 2, unknown: 1 });
  assert.equal(share(1, 4), '25%');
  assert.equal(share(1, 0), '—');
});

test('kind of a line or charge', () => {
  assert.equal(typeOf('waiver'), 'waiver');
  assert.equal(typeOf('checkin', 'Online check-in: Security deposit'), 'deposit');
  assert.equal(typeOf('checkin', 'Online check-in: Damage waiver'), 'waiver');
  assert.equal(typeOf('extra-nights', 'Extra nights · 1 night'), 'extra-nights');
  assert.equal(typeOf('hot-tub'), 'other');
  assert.equal(typeOf(null), 'other');
});

test('state of a payment', () => {
  assert.equal(paymentState({ status: 'paid', followUps: [] }), 'done');
  assert.equal(paymentState({ status: 'paid', followUps: [{ done: false }] }), 'open');
  assert.equal(paymentState({ status: 'held', followUps: [] }), 'open');
  assert.equal(paymentState({ status: 'released', followUps: [{ done: true }] }), 'done');
  assert.equal(paymentState({ status: 'refunded', followUps: [] }), 'back');
  assert.equal(paymentState({ status: 'held', followUps: [], holdEndsOn: '2026-12-01' }, '2026-12-03'), 'done');
  assert.equal(paymentState({ status: 'held', followUps: [], holdEndsOn: '2026-12-05' }, '2026-12-03'), 'open');
});

test('what a payment brought in, all or by kind', () => {
  const lines = [{ item: 'waiver', label: 'Damage waiver', amount: 55 }, { item: 'pet', label: 'Pet fee', amount: 100 }];
  assert.equal(collectedOf({ status: 'paid', amount: 155, refunded: 0, lines }), 155);
  assert.equal(collectedOf({ status: 'paid', amount: 155, refunded: 0, lines }, 'pet'), 100);
  assert.equal(collectedOf({ status: 'paid', amount: 155, refunded: 31, lines }, 'pet'), 80);
  assert.equal(collectedOf({ status: 'refunded', amount: 155, refunded: 155, lines }), 0);
  const dep = [{ item: 'deposit', label: 'Security deposit', amount: 350, hold: true }, { item: 'early-checkin', label: 'Early check-in', amount: 40 }];
  assert.equal(collectedOf({ status: 'held', amount: 390, refunded: 0, lines: dep }), 0);
  assert.equal(collectedOf({ status: 'released', amount: 40, refunded: 0, lines: dep }), 40);
  assert.equal(collectedOf({ status: 'released', amount: 40, refunded: 0, lines: dep }, 'deposit'), 0);
  assert.equal(collectedOf({ status: 'paid', amount: 140, refunded: 0, lines: dep }, 'deposit'), 100);
});

test('a custom period', () => {
  assert.deepEqual(periodOf('2026-11-01', '2026-11-30'), { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(periodOf('2026-11-30', '2026-11-01'), null);
  assert.equal(periodOf('2026-11-01', 'x'), null);
  assert.equal(periodOf('2022-01-01', '2026-11-01'), null);
  assert.equal(nextDay('2026-12-31'), '2027-01-01');
});
