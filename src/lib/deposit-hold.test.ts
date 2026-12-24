import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depositConsent, holdError, holdPlan } from './deposit-hold.ts';

test('a short stay is held from the arrival day, released two days after check-out', () => {
  assert.deepEqual(holdPlan('2026-12-26', '2026-12-29', '2026-12-24'), { holdOn: '2026-12-26', releaseOn: '2026-12-31' });
});

test('a long stay is held late enough to still stand after check-out', () => {
  // 12 nights: placed 4 days before check-out, so it lasts through the release day.
  assert.deepEqual(holdPlan('2026-12-26', '2027-01-07', '2026-12-24'), { holdOn: '2027-01-03', releaseOn: '2027-01-09' });
});

test('a check-in done during the stay holds today', () => {
  assert.deepEqual(holdPlan('2026-12-20', '2026-12-25', '2026-12-24'), { holdOn: '2026-12-24', releaseOn: '2026-12-27' });
});

test('the guest reads when the hold is placed', () => {
  assert.match(depositConsent(350, { holdOn: '2026-12-26', releaseOn: '2026-12-31' }), /\$350 security deposit: we place it as a temporary hold on 2026-12-26/);
  assert.match(depositConsent(350, null), /temporary hold \(nothing is charged\)/);
});

test('off-session errors in words', () => {
  assert.match(holdError('Stripe: Your card was declined. This transaction requires authentication.'), /3-D Secure/);
  assert.doesNotMatch(holdError("Stripe: No such PaymentMethod: 'pm_x'; Learn more at https://stripe.com/docs/connect/authentication"), /3-D Secure/);
  assert.match(holdError('Stripe: Your card has insufficient funds.'), /declined \(Your card has insufficient funds\.\)/);
});
