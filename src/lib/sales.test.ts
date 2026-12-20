import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterTouch, CADENCE, mapHeaders, normalizePhone, readLeadsCsv, csvTemplate, dueState, fillIntro, DEFAULT_INTRO_OWNER, DEFAULT_INTRO_AGENT, firstName, isOptOut, qualFlags } from './sales.ts';
import { segments } from './sms.ts';

test('phones: US numbers to E.164, the rest empty', () => {
  assert.equal(normalizePhone('(214) 555-0134'), '+12145550134');
  assert.equal(normalizePhone('1-214-555-0134'), '+12145550134');
  assert.equal(normalizePhone('+1 214.555.0134'), '+12145550134');
  assert.equal(normalizePhone('555-0134'), '');
  assert.equal(normalizePhone('123-456-7890'), '');   // area code cannot start with 1
  assert.equal(normalizePhone(null), '');
});

test('headers: canonical, aliases, unknown named', () => {
  const { map, unknown } = mapHeaders(['Owner', 'Phone Number', 'Days on Market', 'Zillow URL', 'Color']);
  assert.deepEqual(map, { owner_name: 0, phone: 1, days_listed: 2, listing_url: 3 });
  assert.deepEqual(unknown, ['Color']);
});

test('csv: template reads back as one lead', () => {
  const r = readLeadsCsv(csvTemplate());
  assert.equal(r.leads.length, 1);
  assert.equal(r.leads[0]!.phone, '+12145550134');
  assert.equal(r.leads[0]!.fit_score, 10);
  assert.equal(r.leads[0]!.asking, 2800);
  assert.equal(r.leads[0]!.listing_type, 'rent'); assert.equal(r.leads[0]!.furnished, true);
  assert.equal(r.leads[0]!.contact_role, 'agent'); assert.equal(r.leads[0]!.price_drops, 2);
  assert.match(r.leads[0]!.listing_url ?? '', /^https:/);
});

test('csv: duplicates and unworkable rows are skipped with a reason', () => {
  const r = readLeadsCsv('name,phone,address,rent\nA,214-555-0134,,"$2,500/mo"\nB,(214) 555 0134,,\nC,,,\nD,,9 Oak Street,\nE,,9 oak st.,');
  assert.equal(r.leads.length, 2);
  assert.equal(r.leads[0]!.asking, 2500);
  assert.deepEqual(r.skipped.map(s => s.row), [3, 4, 6]);
});

test('csv: no phone or address column → nothing, with why', () => {
  const r = readLeadsCsv('name,email\nA,a@b.c');
  assert.equal(r.leads.length, 0);
  assert.match(r.skipped[0]!.why, /phone/);
});

test('cadence: no answer moves new → contacting, spaces touches, then nurture', () => {
  let lead = { stage: 'new' as const as never, attempts: 0 };
  const t = '2026-12-19';
  let r = afterTouch(lead, 'no-answer', t);
  assert.equal(r.stage, 'contacting'); assert.equal(r.attempts, 1); assert.equal(r.next_at, '2026-12-20');
  lead = { stage: 'contacting' as never, attempts: CADENCE.length };
  r = afterTouch(lead, 'voicemail', t);
  assert.equal(r.stage, 'nurture'); assert.equal(r.next_at, '2027-02-17');
});

test('cadence: talked → qualified with attempts reset; no → lost with reason', () => {
  assert.deepEqual(afterTouch({ stage: 'contacting', attempts: 3 }, 'connected', '2026-12-19'),
    { attempts: 0, next_at: '2026-12-21', stage: 'qualified' });
  assert.equal(afterTouch({ stage: 'proposal', attempts: 0 }, 'connected', '2026-12-19').stage, 'proposal');
  const lost = afterTouch({ stage: 'contacting', attempts: 2 }, 'not-interested', '2026-12-19');
  assert.equal(lost.stage, 'lost'); assert.equal(lost.lost_reason, 'Not interested');
  assert.equal(afterTouch({ stage: 'new', attempts: 0 }, 'callback', '2026-12-19', '2026-12-28').next_at, '2026-12-28');
});

test('due state', () => {
  assert.equal(dueState(null, '2026-12-19'), 'none');
  assert.equal(dueState('2026-12-18', '2026-12-19'), 'overdue');
  assert.equal(dueState('2026-12-19', '2026-12-19'), 'today');
});

test('intro: filled, no empty placeholders, at most 2 segments', () => {
  const ctx = { sender: 'Shannon', showcase_url: null, booking_url: null };
  const lead = { owner_name: 'JANE doe', address: '4521 Pecan Hollow Dr, Frisco, TX', city: 'Frisco', days_listed: 94 };
  const t = fillIntro(DEFAULT_INTRO_OWNER, lead, ctx);
  assert.match(t, /^Hi Jane, this is Shannon/);
  assert.match(t, /on Pecan Hollow Dr has been on the market 94 days/);
  assert.ok(segments(t).count <= 2, t);
  assert.ok(segments(fillIntro(DEFAULT_INTRO_AGENT, lead, ctx)).count <= 2);
  const bare = fillIntro(DEFAULT_INTRO_OWNER, { owner_name: null, address: null, city: null, days_listed: null }, ctx);
  assert.match(bare, /^Hi, this is/);
  assert.doesNotMatch(bare, /\{|\}/);
});

test('first name, opt-out, flags', () => {
  assert.equal(firstName('The Smith Trust'), '');
  assert.equal(firstName('maria'), 'Maria');
  assert.ok(isOptOut('STOP')); assert.ok(isOptOut(' stop please')); assert.ok(!isOptOut('Stopping by tomorrow?'));
  assert.ok(!isOptOut('Yes, interested'));
  assert.deepEqual(qualFlags({ occupancy: 'Owner lives there', fit: 'Hands-on / emotional' }), ['Owner lives there', 'Hands-on owner']);
});
