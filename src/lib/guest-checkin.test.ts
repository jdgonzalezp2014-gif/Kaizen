import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protectionOff, bookedCap, protectionTerms, bill, doorCodeFor, noDoorCode, entry, portalFrom, newFlow, doneFlow, nextStep, progress, protectionFor, rulesList, steps, IDENTITY_STEP_ON, flowExtras, arrivalTimes, LATE_ARRIVAL, partyOf, PARTY_MAX, type Flow } from './guest-checkin.ts';
import type { GuestStay } from './guest-portal.ts';

const stay = (o: Partial<GuestStay> = {}): GuestStay => ({
  id: '101', guestFirst: 'Ana', unitName: 'Frisco 3BR', address: null, photo: null,
  arrival: '2026-11-14', departure: '2026-11-18', checkInTime: '4:00 PM', checkOutTime: '11:00 AM', guests: 4,
  channel: 'direct', total: 0, paid: 0, nightly: 180, freeBefore: 1, freeAfter: 2, turnIn: true, turnOut: false,
  guideReleaseAt: '2026-11-13T17:00:00Z', pay: { provider: 'none', url: null }, ...o,
});
const P = protectionFor('apartment');
const NOW = new Date('2026-11-14T12:00:00Z');
const f = (o: Partial<Flow>): Flow => ({ ...newFlow(), ...o });

test('protection: defaults by unit type, a listing value wins, blanks keep the default', () => {
  assert.deepEqual(protectionFor('house'), { waiver: { price: 55, base: 55, week: 75, month: 99, cap: 1500 }, deposit: { hold: 350 } });
  assert.deepEqual(protectionFor('room', { waiverBase: 35, waiverCap: null }), { waiver: { price: 35, base: 35, week: 75, month: 99, cap: 1000 }, deposit: { hold: 350 } });
  assert.equal(protectionFor('room', { depositHold: -5 }).deposit.hold, 350);
});

test('protection: the waiver by stay length — $55, $75 from 7 nights, $99 from 28 (owner, 2026-11-26)', () => {
  assert.equal(protectionFor('house', {}, 3).waiver.price, 55);
  assert.equal(protectionFor('house', {}, 6).waiver.price, 55);
  assert.equal(protectionFor('house', {}, 7).waiver.price, 75);
  assert.equal(protectionFor('house', {}, 27).waiver.price, 75);
  assert.equal(protectionFor('house', {}, 28).waiver.price, 99);
  assert.equal(protectionFor('house', { waiverWeek: 80 }, 10).waiver.price, 80);
  assert.equal(protectionFor('house', {}, 0).waiver.price, 55);
});

test('steps: four required, extras optional, pay only when something is charged', () => {
  const st = steps(newFlow(), stay(), P);
  assert.deepEqual(st.map(x => x.key), ['details', ...(IDENTITY_STEP_ON ? ['identity'] : []), 'protection', 'rules', 'extras']);
  assert.deepEqual(progress(st), { done: 0, of: IDENTITY_STEP_ON ? 4 : 3 });
  assert.equal(nextStep(st), 'details');
  const withWaiver = steps(f({ details: true, identity: true, protection: 'waiver' }), stay(), P);
  assert.equal(withWaiver.at(-1)!.key, 'pay');
  assert.equal(nextStep(withWaiver), 'rules');
  assert.deepEqual(progress(withWaiver), IDENTITY_STEP_ON ? { done: 3, of: 5 } : { done: 2, of: 4 });
});

test('no "None of them" (owner, 2026-11-26): only a stay already checked in with it keeps it', () => {
  const base = { details: true, identity: true, rules: true, extrasSeen: true } as const;
  assert.equal(steps(f(base), stay({ channel: 'airbnb' }), P).find(x => x.key === 'protection')!.done, false);
  assert.equal(steps(f({ ...base, protection: 'none' }), stay({ channel: 'airbnb' }), P).find(x => x.key === 'protection')!.done, false);
  const kept = steps(f({ ...base, protection: 'none' }), stay({ channel: 'airbnb', checkedIn: true }), P);
  assert.equal(kept.find(x => x.key === 'protection')!.done, true);
  assert.equal(kept.some(x => x.key === 'pay'), false);
  assert.equal(bill(f({ protection: 'waiver' }), stay({ channel: 'airbnb' }), P).today, 55);
  assert.equal(steps(f({ ...base, protection: 'none' }), stay(), P).find(x => x.key === 'protection')!.done, false);
});

test('bill: waiver is charged, deposit is held, extras are charged now; early on a turnover drops off', () => {
  assert.deepEqual(bill(f({ protection: 'waiver' }), stay(), P), { lines: [{ label: 'Damage waiver', amount: 55, kind: 'charge', item: 'waiver', note: 'Covers up to $1,500' }], today: 55, hold: 0 });
  const b = bill(f({ protection: 'deposit', extras: { 'welcome': {}, 'early-checkin': { time: '1:00 PM' } } }), stay(), P);
  assert.equal(b.today, 35);
  assert.equal(b.hold, 350);
  assert.deepEqual(b.lines.map(l => l.kind), ['hold', 'charge']);
  const n = bill(f({ extras: { 'early-checkin': { time: '1:00 PM' } } }), stay({ turnIn: false }), P);
  assert.deepEqual(n.lines.map(l => [l.item, l.kind]), [['early-checkin', 'charge']]);
});

test('entry opens after the required steps and the release time', () => {
  assert.deepEqual(entry(newFlow(), stay(), P, NOW), { open: false, why: 'steps' });
  assert.deepEqual(entry(doneFlow(), stay(), P, NOW), { open: true });
  assert.deepEqual(entry(doneFlow(), stay({ guideReleaseAt: '2026-11-14T17:00:00Z' }), P, NOW), { open: false, why: 'release', at: '2026-11-14T17:00:00Z' });
  // Waiver picked but not paid: still closed.
  assert.equal(entry({ ...doneFlow(), paid: false }, stay(), P, NOW).open, false);
});

test('flow extras: a short stay hides the mid-stay clean', () => {
  assert.deepEqual(flowExtras(stay({ turnIn: false })).map(x => x.u.kind), ['early-checkin', 'late-checkout', 'mid-clean', 'welcome']);
  assert.deepEqual(flowExtras(stay({ turnIn: false, departure: '2026-11-16' })).map(x => x.u.kind), ['early-checkin', 'late-checkout', 'welcome']);
  // A guest leaving the day this one arrives: no early check-in to sell.
  assert.deepEqual(flowExtras(stay()).map(x => x.u.kind), ['late-checkout', 'mid-clean', 'welcome']);
});

test('rules: lines, bullets and "Title: detail" become short items', () => {
  assert.deepEqual(rulesList('No smoking: $250 fee\n- Quiet hours 10 PM – 8 AM\n• No parties — registered guests only'), [
    { title: 'No smoking', detail: '$250 fee' },
    { title: 'Quiet hours 10 PM – 8 AM', detail: '' },
    { title: 'No parties', detail: 'registered guests only' },
  ]);
  assert.deepEqual(rulesList(''), []);
  assert.deepEqual(rulesList('No pets. No smoking.').map(r => r.title), ['No pets', 'No smoking']);
});

test('portal fields from the record: unit type and protection, blanks and junk ignored', () => {
  assert.deepEqual(portalFrom({ unit_type: 'Apartment', waiver_price: '$59', waiver_cap: 2000, deposit_hold: '' }),
    { unitType: 'apartment', protection: { waiverBase: 59, waiverWeek: null, waiverMonth: null, waiverCap: 2000, depositHold: null } });
  assert.deepEqual(portalFrom({ waiver_price: 55, insurance_fee: 12, waiver_month: 120, damage_deposit: 300 }).protection, { waiverBase: 55, waiverWeek: null, waiverMonth: 120, waiverCap: null, depositHold: 300 });
  assert.deepEqual(portalFrom(null), { unitType: null, protection: { waiverBase: null, waiverWeek: null, waiverMonth: null, waiverCap: null, depositHold: null } });
});

test('doorCodeFor: smart lock → reservation code, else the Repository code; fob / keys → none', () => {
  assert.equal(doorCodeFor('Yale Smart Lock', '2580', null), '2580');
  assert.equal(doorCodeFor('Schlage Smart Lock', '2580', '7731'), '7731');
  assert.equal(doorCodeFor('Access Fob', '2580', '7731'), null);
  assert.equal(doorCodeFor('Keys', null, '7731'), null);
  assert.equal(doorCodeFor('None', null, null), null);
  assert.equal(doorCodeFor(null, ' ', '4821'), '4821');
});

test('noDoorCode: only fob / keys houses go without a code by design', () => {
  assert.equal(noDoorCode('Access Fob'), true);
  assert.equal(noDoorCode('Keys'), true);
  assert.equal(noDoorCode('Schlage Smart Lock'), false);
  assert.equal(noDoorCode('Yale Smart Lock'), false);
  assert.equal(noDoorCode(null), false);
});

test('portalFrom: blank Unit type falls back to Property type', () => {
  assert.equal(portalFrom({ property_type: 'Apartment' }).unitType, 'apartment');
  assert.equal(portalFrom({ property_type: 'House', unit_type: 'Room' }).unitType, 'room');
  assert.equal(portalFrom({}).unitType, null);
});

test('arrivalTimes: from check-in every 30 minutes, then after midnight', () => {
  const t = arrivalTimes('4:00 PM');
  assert.equal(t[0], '4:00 PM'); assert.equal(t[1], '4:30 PM'); assert.equal(t.at(-2), '11:30 PM'); assert.equal(t.at(-1), LATE_ARRIVAL);
  assert.equal(arrivalTimes('3:15 PM')[0], '3:30 PM');
});

test('cleanPhone: US 10 / 11 digits and +country numbers; anything short is not a number', async () => {
  const { cleanPhone } = await import('./guest-checkin.ts');
  assert.equal(cleanPhone('(312) 555-0199'), '+13125550199');
  assert.equal(cleanPhone('1 312 555 0199'), '+13125550199');
  assert.equal(cleanPhone('+57 300 123 4567'), '+573001234567');
  assert.equal(cleanPhone('555-0199'), null);
  assert.equal(cleanPhone(42), null);
});

test('party: the guest\'s answer wins, else the booking; held to the house and the form (owner, 2026-12-06)', () => {
  const g = { name: 'Ana', email: null, phone: null, adults: 2, children: 1, infants: 0, pets: 1 };
  assert.deepEqual(partyOf(f({}), stay({ guest: g })), { adults: 2, children: 1, infants: 0, pets: 1 });
  assert.deepEqual(partyOf(f({ party: { adults: 3, children: 0, infants: 1, pets: 0 } }), stay({ guest: g })), { adults: 3, children: 0, infants: 1, pets: 0 });
  // no guest record: the booked head count is the adults
  assert.deepEqual(partyOf(f({}), stay({ guests: 4 })), { adults: 4, children: 0, infants: 0, pets: 0 });
  // at least one adult; children held to the house maximum; pets and infants to the form's
  assert.deepEqual(partyOf(f({ party: { adults: 0, children: 9, infants: 99, pets: 9 } }), stay({ maxGuests: 4 })), { adults: 1, children: 3, infants: PARTY_MAX.infants, pets: PARTY_MAX.pets });
});

test('bill: a pet declared in details is charged once, by the house rules\' tiers; paid or not offered it is left out', () => {
  const declared = (pets: number) => f({ details: true, party: { adults: 2, children: 0, infants: 0, pets } });
  const lines = (fl: Flow, s: GuestStay) => bill(fl, s, P, NOW).lines.filter(l => l.item === 'pet');
  // 4 nights → $150 per pet
  assert.deepEqual(lines(declared(1), stay()).map(l => [l.label, l.amount]), [['Pet fee', 150]]);
  assert.deepEqual(lines(declared(2), stay()).map(l => [l.label, l.amount]), [['Pet fee × 2', 300]]);
  assert.equal(lines(declared(0), stay()).length, 0);
  assert.equal(lines(declared(1), stay({ petPaid: true })).length, 0);
  assert.equal(lines(declared(1), stay({ notOffered: ['pet'] })).length, 0);
  // not confirmed yet, or no answer (the booking's own pet is not charged by the page): nothing
  assert.equal(lines(f({ party: { adults: 2, children: 0, infants: 0, pets: 1 } }), stay()).length, 0);
  assert.equal(lines(f({ details: true }), stay({ guest: { name: 'A', email: null, phone: null, adults: 2, children: 0, infants: 0, pets: 1 } })).length, 0);
});

test('bill: the team\'s adjustments — an item edited takes its amount, a removed one leaves the bill (charge-adjust.ts)', () => {
  const declared = f({ details: true, protection: 'deposit', party: { adults: 2, children: 0, infants: 0, pets: 1 }, extras: { welcome: {} } });
  const items = (s: GuestStay) => bill(declared, s, P, NOW).lines.map(l => [l.item, l.amount]);
  const base = items(stay());
  assert.ok(base.some(([i]) => i === 'pet'));
  // pet removed: off the bill, the rest unchanged
  assert.deepEqual(items(stay({ adjust: { pet: 0 } })), base.filter(([i]) => i !== 'pet'));
  // pet set to $50, deposit to $200
  const b = bill(declared, stay({ adjust: { pet: 50, deposit: 200 } }), P, NOW);
  assert.equal(b.lines.find(l => l.item === 'pet')!.amount, 50);
  assert.equal(b.hold, 200);
  // everything removed → no lines, so no Pay step
  const none = bill(f({ protection: 'waiver' }), stay({ adjust: { waiver: 0 } }), P, NOW);
  assert.equal(none.lines.length, 0);
  assert.equal(steps(f({ protection: 'waiver', details: true, rules: true, extrasSeen: true }), stay({ adjust: { waiver: 0 } }), P, NOW).some(x => x.key === 'pay'), false);
});

test('protection off: deposit and waiver both $0 on the record → no protection step and no protection line', () => {
  const off = protectionFor('apartment', portalFrom({ damage_deposit: 0, waiver_price: '0' }).protection, 10);
  assert.equal(protectionOff(off), true);
  assert.equal(protectionOff(protectionFor('apartment', portalFrom({ damage_deposit: 0 }).protection)), false);
  const s = stay({ channel: 'vrbo' });
  assert.ok(!steps(newFlow(), s, off).some(x => x.key === 'protection'));
  assert.deepEqual(bill({ ...newFlow(), protection: 'waiver' }, s, off).lines, []);
});

test('the house cap is $1,500 for new bookings; one booked before 2027 keeps the $3,000 it was shown', () => {
  const cap = (t: 'house' | 'apartment' | null, o: object, at: unknown) => protectionFor(t ?? 'house', bookedCap(t, o, at)).waiver.cap;
  assert.equal(cap('house', {}, '2026-12-24 18:50:00'), 3000);
  assert.equal(cap(null, {}, '2026-12-24T18:50:00Z'), 3000);
  assert.equal(cap('house', {}, '2027-01-01 06:00:00'), 1500);
  assert.equal(cap('house', {}, undefined), 1500);
  assert.equal(cap('house', { waiverCap: 2000 }, '2026-12-24 18:50:00'), 2000);
  assert.equal(cap('apartment', {}, '2026-12-24 18:50:00'), 1500);
  assert.match(protectionTerms(protectionFor('house')).waiver[0]!, /up to \$1,500/);
});
