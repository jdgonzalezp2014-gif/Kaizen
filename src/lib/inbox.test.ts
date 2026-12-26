import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiPrompt, linkBySms, vrboSplit, SMS_ONE, TEXTED, condMet, RECIPES, phaseOf, stayOrder, portalLines, appliesTo, awaitingReply, scopeWords, threadTabs, tabOf, waits, dueAt, fill, guestAiFrom, guideFacts, hostawayIso, isPortalUrl, maskPhone, matchesFilter, mergeThread, senderName, pendingOf, caseLine, planFor,
  portalLink, stageOf, stayWindow, suggestionFromAi, varsFor, whenWords, zonedInstant, type InboxRow, type Stay, type Template, type ThreadMsg, bookingLinks, condWords, condsOf, paidOf, signedOf, mergeRows, pageEnd, findSince, findSpan, nextFind } from './inbox.ts';

const stay: Stay = { reservationId: '71', listingId: '9', listing: 'P2-1406', guest: 'Ana Ruiz', arrival: '2026-11-20', departure: '2026-11-23', status: 'new', bookedAt: '2026-11-10T15:00:00Z' };
const tpl = (o: Partial<Template>): Template => ({ id: 't1', name: 'Welcome', body: 'Hi {{first_name}}', channel: 'hostaway', trigger: 'before_checkin', offsetHours: 24, active: true, listingIds: null, conditions: [], holdHours: null, ...o });
const msg = (o: Partial<ThreadMsg>): ThreadMsg => ({ id: 'm', at: '2026-11-16T10:00:00Z', incoming: true, body: 'hi', channel: 'hostaway', status: 'received', ...o });

test('a stay moves through its stages by the day', () => {
  assert.equal(stageOf(stay, '2026-11-18'), 'upcoming');
  assert.equal(stageOf(stay, '2026-11-20'), 'arriving');
  assert.equal(stageOf(stay, '2026-11-21'), 'staying');
  assert.equal(stageOf(stay, '2026-11-23'), 'leaving');
  assert.equal(stageOf(stay, '2026-11-24'), 'past');
  assert.equal(stageOf({ ...stay, status: 'cancelled' }, '2026-11-21'), 'cancelled');
  assert.equal(stageOf({ ...stay, status: 'inquiryPreapproved' }, '2026-11-21'), 'inquiry');
});

test('the list filters by what the stay is today', () => {
  const row = { ...stay, conversationId: 'c', photo: null, channel: 'airbnb', guests: 2, unread: true, lastAt: null, lastIncoming: true, preview: '', tasks: 0, scheduled: 0 } as InboxRow;
  assert.ok(matchesFilter(row, 'now', '2026-11-21'));
  assert.ok(!matchesFilter(row, 'now', '2026-11-18'));
  assert.ok(matchesFilter(row, 'upcoming', '2026-11-18'));
  assert.ok(matchesFilter(row, 'unread', '2026-11-18'));
  assert.ok(matchesFilter(row, 'past', '2026-12-01'));
});

test('Hostaway dates are UTC; a phone shows only its last four', () => {
  assert.equal(hostawayIso('2026-11-16 23:14:52'), '2026-11-16T23:14:52Z');
  assert.equal(hostawayIso('soon'), null);
  assert.equal(maskPhone('+1 (469) 555-0142'), '••• 0142');
  assert.equal(maskPhone('12'), null);
});

test('a template is filled, and a variable with no value is named — never sent blank', () => {
  const v = varsFor(stay, null);
  assert.deepEqual(fill('Hi {{first_name}}, see you {{checkin}} at {{ checkin_time }} for {{nights}} nights.', v),
    { text: 'Hi Ana, see you Friday, November 20 at 4 PM for 3 nights.', missing: [] });
  assert.deepEqual(fill('Check in here: {{portal_link}}', v).missing, ['portal_link']);
  assert.equal(fill('{{portal_link}}', varsFor(stay, 'https://stay.example.com/guest/71.abc')).text, 'https://stay.example.com/guest/71.abc');
});

test('a wall-clock hour in the listing\'s zone becomes the right instant, across daylight saving', () => {
  assert.equal(zonedInstant('2026-11-20', 16, 'America/Chicago').toISOString(), '2026-11-20T22:00:00.000Z'); // CST, UTC-6
  assert.equal(zonedInstant('2026-07-04', 16, 'America/Chicago').toISOString(), '2026-07-04T21:00:00.000Z'); // CDT, UTC-5
});

test('when a template goes: offsets around check-in, check-out and the booking', () => {
  const tz = 'America/Chicago';
  assert.equal(dueAt(tpl({}), stay, tz)!.toISOString(), '2026-11-19T22:00:00.000Z');
  assert.equal(dueAt(tpl({ trigger: 'after_checkin', offsetHours: 2 }), stay, tz)!.toISOString(), '2026-11-21T00:00:00.000Z');
  assert.equal(dueAt(tpl({ trigger: 'before_checkout', offsetHours: 0 }), stay, tz)!.toISOString(), '2026-11-23T17:00:00.000Z');
  assert.equal(dueAt(tpl({ trigger: 'booked', offsetHours: 1 }), stay, tz)!.toISOString(), '2026-11-10T16:00:00.000Z');
  assert.equal(dueAt(tpl({ trigger: 'manual' }), stay, tz), null);
  assert.equal(whenWords(tpl({})), '1 day before check-in');
  assert.equal(whenWords(tpl({ trigger: 'after_checkout', offsetHours: 3 })), '3 hours after check-out');
  assert.equal(whenWords(tpl({ trigger: 'booked', offsetHours: 0 })), 'At booking');
});

test('the plan of a stay: planned, due inside the grace, missed after it, and never twice', () => {
  const tz = 'America/Chicago', t = [tpl({}), tpl({ id: 't2', name: 'Off', active: false }), tpl({ id: 't3', trigger: 'manual' })];
  const at = (iso: string) => planFor(stay, t, [], new Date(iso), tz).map(p => p.state);
  assert.deepEqual(at('2026-11-19T10:00:00Z'), ['planned']);
  assert.deepEqual(at('2026-11-19T23:00:00Z'), ['due']);
  assert.deepEqual(at('2026-11-20T09:00:00Z'), ['missed']);
  assert.deepEqual(planFor(stay, t, [{ templateId: 't1', status: 'staged' }], new Date('2026-11-19T23:00:00Z'), tz).map(p => p.state), ['staged']);
  assert.deepEqual(planFor({ ...stay, status: 'cancelled' }, t, [], new Date('2026-11-19T23:00:00Z'), tz), []);
  assert.deepEqual(stayWindow([tpl({ offsetHours: 72 })], '2026-11-16'), { from: '2026-11-12', to: '2026-11-20' });
});

test('"At booking" waits for a request to be accepted: due for 72 h after the request came in, then missed', () => {
  const tz = 'America/Chicago', w = [tpl({ trigger: 'booked', offsetHours: 0 })];
  // Esther, Amber Valley: request 2026-12-20 14:52 UTC, accepted a day or more later.
  const req = { ...stay, arrival: '2026-12-26', departure: '2027-01-05', bookedAt: '2026-12-20T14:52:43Z', status: 'modified' };
  const at = (iso: string) => planFor(req, w, [], new Date(iso), tz).map(p => p.state);
  assert.deepEqual(at('2026-12-22T19:00:00Z'), ['due']);
  assert.deepEqual(at('2026-12-23T15:00:00Z'), ['missed']);
  assert.deepEqual(planFor({ ...req, status: 'pending' }, w, [], new Date('2026-12-20T15:00:00Z'), tz), []);
});

test('one timeline: the channel\'s copy of a sent message wins, staged and scheduled rows stay', () => {
  const channel = [msg({ id: 'a' }), msg({ id: 'b', incoming: false, body: 'Hello  Ana', status: 'sent', at: '2026-11-16T10:05:00Z' })];
  const ours = [msg({ id: 'o1', incoming: false, body: 'Hello Ana', status: 'sent', ours: true, at: '2026-11-16T10:05:01Z' }),
    msg({ id: 'o2', incoming: false, body: 'Later', status: 'scheduled', ours: true, at: '2026-11-17T10:00:00Z' }),
    msg({ id: 'o3', incoming: false, body: 'Gone', status: 'cancelled', ours: true, at: '2026-11-16T11:00:00Z' })];
  assert.deepEqual(mergeThread(channel, ours).map(m => m.id), ['a', 'b', 'o2']);
  assert.ok(awaitingReply([msg({})]));
  assert.ok(!awaitingReply(channel));
});
test('mergeThread: a message Kaizen sent keeps its author on the channel copy; Hostaway names win', () => {
  const at = '2026-11-23T10:00:00.000Z';
  const channel: ThreadMsg[] = [
    { id: 'h1', at, incoming: false, body: 'Hi  there', channel: 'hostaway', status: 'sent' },
    { id: 'h2', at, incoming: false, body: 'From Hostaway', channel: 'hostaway', status: 'sent', by: 'Shannon' },
  ];
  const ours: ThreadMsg[] = [{ id: 'k1', at, incoming: false, body: 'Hi there', channel: 'hostaway', status: 'sent', ours: true, by: 'amy@x.com' }];
  assert.deepEqual(mergeThread(channel, ours).map(m => [m.id, m.by]), [['h1', 'amy@x.com'], ['h2', 'Shannon']]);
  assert.equal(senderName('Amy@x.com', new Map([['amy@x.com', 'Amanda']])), 'Amanda');
  assert.equal(senderName('bob@x.com', new Map()), 'bob');
  assert.equal(senderName('Kaizen AI', new Map()), 'Kaizen AI');
});


test('the AI settings are made whole; "auto" does not exist yet', () => {
  assert.deepEqual(guestAiFrom(null), { mode: 'off', provider: 'claude', model: 'claude-opus-5-5', instructions: '', business: '', autoDraft: true, portalFirst: true, oldPortalNotice: true, autoCheckin: false });
  assert.deepEqual(guestAiFrom({ mode: 'auto', provider: 'gemini', model: 'bad model!', instructions: ' be kind ' }),
    { mode: 'suggest', provider: 'gemini', model: 'gemini-3.6-flash', instructions: 'be kind', business: '', autoDraft: true, portalFirst: true, oldPortalNotice: true, autoCheckin: false });
  assert.equal(guestAiFrom({ autoDraft: false, oldPortalNotice: false }).autoDraft, false);
  assert.equal(guestAiFrom({ mode: 'suggest', autoCheckin: true }).autoCheckin, false, 'drafts only: the AI never sends on its own');
  assert.equal(guestAiFrom({ mode: 'auto', autoCheckin: true }).autoCheckin, false, 'not until "Answer on its own" is built');
  assert.equal(guestAiFrom({ autoDraft: false, oldPortalNotice: false }).portalFirst, true);
});

test('the prompt carries the facts, the SOPs and the conversation — and no code is asked for', () => {
  const facts = guideFacts({ address: '1 Main St', wifi: { network: 'Kaizen', password: 'pw' }, checkIn: '4 PM', checkOut: '11 AM', parking: null, access: null, manual: null, rules: 'No parties', phone: null },
    { unitName: 'P2-1406', notOffered: ['pet'] });
  assert.match(facts, /Wi-Fi: network "Kaizen", password "pw"/);
  assert.match(facts, /Not offered here: pet/);
  const p = aiPrompt({ stay, today: '2026-11-21', facts, sops: [{ id: '1', title: 'Late check-out', steps: [{ text: 'Check the board' }] }],
    thread: [msg({ body: 'Can I leave at 1pm?' }), msg({ status: 'staged', incoming: false, body: 'not sent' })], instructions: 'Sign as Kaizen', company: 'Kaizen' });
  assert.match(p.system, /Never write a door, gate or lockbox code/);
  assert.match(p.system, /Sign as Kaizen/);
  assert.match(p.user, /\[Late check-out\]/);
  assert.match(p.user, /GUEST: Can I leave at 1pm\?/);
  assert.doesNotMatch(p.user, /not sent/);
  assert.match(p.user, /COMPANY\n\(no general facts written yet\)/);
});

test('before a booking: no address, Wi-Fi or arrival steps; Airbnb keeps it on Airbnb; the booking and company facts travel', () => {
  const g = { address: '1 Main St', wifi: { network: 'Kaizen', password: 'pw' }, checkIn: '4 PM', checkOut: '11 AM', parking: null, access: null, manual: 'https://m', rules: 'No parties', phone: '555',
    steps: [{ title: 'Door', text: 'Use the keypad' }] } as Parameters<typeof guideFacts>[0];
  const pre = guideFacts(g, { unitName: 'X', booked: false });
  assert.doesNotMatch(pre, /1 Main St|Kaizen|keypad|555|https:\/\/m/);
  assert.match(pre, /House rules: No parties/);
  const inquiry = { ...stay, status: 'inquiry' };
  const p = aiPrompt({ stay: inquiry, today: '2026-11-21', facts: pre, sops: [], thread: [msg({ body: 'Is there a TV?' })], instructions: '', company: 'Kaizen',
    business: 'Early check-in $20/hour', stayLines: ['Party: 2 adults'], work: ['Repair: AC — open'], portfolio: ['Lux 1B1B — Plano'], channel: 'airbnbOfficial' });
  assert.match(p.system, /BEFORE a booking/);
  assert.match(p.system, /Airbnb guest: never ask for or offer payment/);
  assert.match(p.user, /COMPANY \(true for every listing\)\nEarly check-in \$20\/hour/);
  assert.match(p.user, /THIS BOOKING\nParty: 2 adults/);
  assert.match(p.user, /OPEN WORK ON THIS STAY \(internal\)\nRepair: AC/);
  assert.match(p.user, /OTHER LISTINGS .*\nLux 1B1B/);
  const booked = aiPrompt({ stay, today: '2026-11-21', facts: '', sops: [], thread: [], instructions: '', company: 'K', channel: 'vrbo' });
  assert.doesNotMatch(booked.system, /BEFORE a booking|Airbnb guest/);
});

test('a suggestion keeps its shape: empty is nothing, low confidence hands off', () => {
  assert.equal(suggestionFromAi({ reply: ' ' }), null);
  assert.deepEqual(suggestionFromAi({ reply: 'Sure', confidence: 'high', handoff: false, reason: '', sources: ['Wi-Fi', 3] }),
    { reply: 'Sure', confidence: 'high', handoff: false, reason: '', sources: ['Wi-Fi', '3'], missing: '' });
  assert.equal(suggestionFromAi({ reply: 'Let me check', missing: ' TV per bedroom ' })!.missing, 'TV per bedroom');
  assert.equal(suggestionFromAi({ reply: 'Hm', confidence: 'what' })!.handoff, true);
});

test('the portal link is built from the account\'s address only', () => {
  assert.equal(portalLink('https://stay.example.com/', '71', 'abc'), 'https://stay.example.com/guest/71.abc');
  assert.equal(portalLink(null, '71', 'abc'), null);
  assert.equal(portalLink('http://x.com', '71', 'abc'), null);
  assert.ok(isPortalUrl('') && isPortalUrl('https://stay.example.com'));
  assert.ok(!isPortalUrl('javascript:alert(1)'));
});

test('an automation is for all listings or the chosen ones', () => {
  assert.ok(appliesTo(tpl({}), '9'));
  assert.ok(appliesTo(tpl({ listingIds: [] }), null));
  assert.ok(appliesTo(tpl({ listingIds: ['9', '4'] }), '9'));
  assert.ok(!appliesTo(tpl({ listingIds: ['4'] }), '9'));
  assert.ok(!appliesTo(tpl({ listingIds: ['4'] }), null));
  assert.equal(scopeWords(tpl({})), 'All listings');
  assert.equal(scopeWords(tpl({ listingIds: ['4'] })), '1 listing');
  const tz = 'America/Chicago', now = new Date('2026-11-19T23:00:00Z');
  assert.deepEqual(planFor(stay, [tpl({ listingIds: ['4'] })], [], now, tz), []);
  assert.deepEqual(planFor(stay, [tpl({ listingIds: ['9'] })], [], now, tz).map(p => p.state), ['due']);
});

test('after online check-in: waits for the guest, goes when done, and can be held until close to arrival', () => {
  const tz = 'America/Chicago', code = tpl({ id: 'c', trigger: 'checkin_done', offsetHours: 0 });
  // Check-in is 2026-11-20 16:00 CST = 22:00Z.
  assert.deepEqual(planFor(stay, [code], [], new Date('2026-11-12T10:00:00Z'), tz).map(p => [p.state, p.at]), [['waiting', null]]);
  const done = { ...stay, checkinDoneAt: '2026-11-12T10:00:00Z' };
  assert.equal(dueAt(code, done, tz)!.toISOString(), '2026-11-12T10:00:00.000Z');
  assert.deepEqual(planFor(done, [code], [], new Date('2026-11-12T10:01:00Z'), tz).map(p => p.state), ['due']);
  const held = { ...code, holdHours: 48 };
  assert.equal(dueAt(held, done, tz)!.toISOString(), '2026-11-18T22:00:00.000Z');
  assert.deepEqual(planFor(done, [held], [], new Date('2026-11-12T10:01:00Z'), tz).map(p => p.state), ['planned']);
  assert.deepEqual(planFor(done, [held], [], new Date('2026-11-18T22:05:00Z'), tz).map(p => p.state), ['due']);
  // Done inside the hold: it goes at once.
  assert.equal(dueAt(held, { ...stay, checkinDoneAt: '2026-11-20T15:00:00Z' }, tz)!.toISOString(), '2026-11-20T15:00:00.000Z');
  assert.equal(whenWords(code), 'When online check-in is done');
  assert.equal(whenWords(held), 'When online check-in is done, not before 2 days ahead of check-in');
  assert.equal(whenWords(tpl({ trigger: 'checkin_done', offsetHours: 2 })), '2 hours after online check-in');
  assert.deepEqual(stayWindow([held], '2026-11-16'), { from: '2026-11-13', to: '2026-11-19' });
});

test('a condition: a reminder is not needed once the check-in is done; "only if done" is judged at its moment', () => {
  const tz = 'America/Chicago', before = new Date('2026-11-19T10:00:00Z'), at = new Date('2026-11-19T23:00:00Z');
  const remind = tpl({ conditions: ['checkin_pending'] }), thanks = tpl({ conditions: ['checkin_done'] });
  assert.deepEqual(planFor(stay, [remind], [], at, tz).map(p => p.state), ['due']);
  assert.deepEqual(planFor({ ...stay, checkinDoneAt: '2026-11-18T10:00:00Z' }, [remind], [], before, tz).map(p => p.state), ['skipped']);
  assert.deepEqual(planFor(stay, [thanks], [], before, tz).map(p => p.state), ['planned']);
  assert.deepEqual(planFor(stay, [thanks], [], at, tz).map(p => p.state), ['skipped']);
  assert.deepEqual(planFor({ ...stay, checkinDoneAt: '2026-11-18T10:00:00Z' }, [thanks], [], at, tz).map(p => p.state), ['due']);
});

test('conditions: payment / agreement / ID, all must hold; unknown payment and no agreement count as done', () => {
  const tz = 'America/Chicago', before = new Date('2026-11-19T10:00:00Z'), at = new Date('2026-11-19T23:00:00Z');
  const payRemind = tpl({ conditions: ['payment_pending'] }), code = tpl({ conditions: ['checkin_done', 'payment_done'] });
  assert.deepEqual(planFor({ ...stay, paid: false }, [payRemind], [], at, tz).map(p => p.state), ['due']);
  assert.deepEqual(planFor({ ...stay, paid: true }, [payRemind], [], before, tz).map(p => p.state), ['skipped']);
  assert.deepEqual(planFor({ ...stay, paid: null }, [payRemind], [], at, tz).map(p => p.state), ['skipped']);
  assert.deepEqual(planFor({ ...stay, paid: false, checkinDoneAt: '2026-11-18T10:00:00Z' }, [code], [], at, tz).map(p => p.state), ['skipped']);
  assert.deepEqual(planFor({ ...stay, paid: true, checkinDoneAt: '2026-11-18T10:00:00Z' }, [code], [], at, tz).map(p => p.state), ['due']);
  assert.deepEqual(condsOf('payment_done,always,checkin_pending,checkin_done,x'), ['checkin_pending', 'payment_done']);
  assert.deepEqual(condsOf('always'), []);
  assert.equal(signedOf('not_signed'), false); assert.equal(signedOf(null), null); assert.equal(paidOf('Unknown'), null);
  assert.equal(condWords(['checkin_pending', 'payment_done']), 'Check-in not done · Paid');
});

test('booking links: Hostaway always, Airbnb by its HM code only', () => {
  assert.deepEqual(bookingLinks({ reservationId: '71', channel: 'airbnbOfficial', channelCode: 'HMYAFSWFWH' }),
    { hostaway: 'https://dashboard.hostaway.com/reservations/71', channel: { label: 'Airbnb', url: 'https://www.airbnb.com/hosting/reservations/details/HMYAFSWFWH' }, profile: null });
  assert.equal(bookingLinks({ reservationId: '71', channel: 'bookingcom', channelCode: '123' }).channel, null);
  assert.equal(bookingLinks({ reservationId: '', channel: 'airbnb', channelCode: null }).hostaway, null);
});

test('house blanks are filled on the server; without a value the message is refused', () => {
  const v = varsFor(stay, null, undefined, { door_code: ' 4821 ', wifi_network: 'Kaizen' });
  assert.equal(fill('Code {{door_code}} · {{wifi_network}}', v).text, 'Code 4821 · Kaizen');
  assert.deepEqual(fill('{{door_code}} {{wifi_password}}', varsFor(stay, null)).missing, ['door_code', 'wifi_password']);
});

test('each way in and out of a conversation is a tab, only the ones that exist', () => {
  const m = (via: string | null, channel: 'hostaway' | 'sms' = 'hostaway') => ({ via, channel });
  assert.equal(tabOf(m('channel')), 'chat');
  assert.equal(tabOf(m('emailFormatted')), 'email');
  assert.equal(tabOf(m('sms')), 'sms');
  assert.equal(tabOf(m(null, 'sms')), 'sms');
  assert.deepEqual(threadTabs({ channel: 'airbnbOfficial', hasEmail: false }, []), ['all', 'chat', 'sms']);
  assert.deepEqual(threadTabs({ channel: 'direct', hasEmail: true }, []), ['all', 'email', 'sms']);
  assert.deepEqual(threadTabs({ channel: 'partner', hasEmail: false }, [m('channel'), m('email')]), ['all', 'chat', 'email', 'sms']);
});

test('"thanks" is not waiting for an answer', () => {
  assert.ok(waits({ lastIncoming: true }));
  assert.ok(!waits({ lastIncoming: true, noReply: true }));
  assert.ok(!waits({ lastIncoming: false }));
});

test('portal first (owner, 2026-11-23): no arrival details before the online check-in; the old check-in is told the system changed', () => {
  const base = { hasLink: true, checkinDone: false, oldPortalDone: false, portalFirst: true, oldNotice: true };
  const before = portalLines(base).join('\n');
  assert.match(before, /NOT DONE/);
  assert.match(before, /complete the online check-in at \{\{portal_link\}\}/);
  assert.doesNotMatch(before, /PREVIOUS/);
  const old = portalLines({ ...base, oldPortalDone: true }).join('\n');
  assert.match(old, /PREVIOUS check-in form .*acknowledge it/);
  assert.match(old, /new online check-in system.*avoid any problem or misunderstanding/);
  assert.match(before, /already filled a form.*separate step/);
  assert.match(portalLines({ ...base, checkinDone: true }).join('\n'), /give the check-in instructions/);
  const inside = portalLines({ ...base, oldPortalDone: true, inHouse: true }).join('\n');
  assert.match(inside, /already staying/);
  assert.doesNotMatch(inside, /NOT DONE|PREVIOUS/);
  assert.doesNotMatch(portalLines({ ...base, oldPortalDone: true, oldNotice: false }).join('\n'), /PREVIOUS/);
  assert.match(portalLines({ ...base, checkinDone: true, oldPortalDone: true }).join('\n'), /DONE\. Their door code/);
  assert.doesNotMatch(portalLines({ ...base, checkinDone: true, oldPortalDone: true }).join('\n'), /PREVIOUS/);
  assert.match(portalLines({ ...base, portalFirst: false }).join('\n'), /may invite them/);
  assert.deepEqual(portalLines({ ...base, hasLink: false }), ['No guest portal yet: do not mention an online check-in or a link.']);
  const p = aiPrompt({ stay, today: '2026-11-21', facts: '', sops: [], thread: [], instructions: '', company: 'K', portal: portalLines(base) });
  assert.match(p.user, /GUEST PORTAL \(online check-in\)\nThe portal link is written exactly as \{\{portal_link\}\}/);
  assert.match(p.system, /GUEST PORTAL, when given, decides/);
  const inquiry = aiPrompt({ stay: { ...stay, status: 'inquiry' }, today: '2026-11-21', facts: '', sops: [], thread: [], instructions: '', company: 'K', portal: portalLines(base) });
  assert.doesNotMatch(inquiry.user, /GUEST PORTAL/);
});

test('a bad experience on record holds the review ask; the AI sees it and what is scheduled (owner, 2026-11-23)', () => {
  const s = { reservationId: '1', listingId: '1', listing: 'L', guest: 'Ana', arrival: '2026-11-20', departure: '2026-11-22', status: 'new' };
  assert.equal(condMet('issue_pending', s), true);
  assert.equal(condMet('issue_pending', { ...s, issue: 'dirty on arrival' }), false);
  assert.deepEqual(condsOf('checkin_done,issue_pending'), ['checkin_done', 'issue_pending']);
  assert.deepEqual(RECIPES.find(r => r.key === 'review')!.t.conditions, ['issue_pending']);
  assert.equal(matchesFilter({ ...s, issue: 'noise' } as never, 'issue', '2026-11-23'), true);
  const p = aiPrompt({ stay: s, today: '2026-11-23', facts: '', sops: [], thread: [], instructions: '', company: 'K', issue: 'dirty on arrival', scheduled: ['2026-11-23 15:00 UTC — automation "Thank you & review"'] });
  assert.match(p.user, /BAD EXPERIENCE ON RECORD \(internal\): dirty on arrival[\s\S]*never ask this guest for a review/);
  assert.match(p.user, /MESSAGES ALREADY SCHEDULED[\s\S]*Thank you & review/);
});

test('an Airbnb guest gets a profile link (their reviews from hosts); other channels and odd ids do not', () => {
  const r = { reservationId: '5', channel: 'airbnbOfficial', channelCode: null };
  assert.equal(bookingLinks({ ...r, guestAccount: '123456789' }).profile, 'https://www.airbnb.com/users/show/123456789');
  assert.equal(bookingLinks({ ...r, guestAccount: 'x/../1' }).profile, null);
  assert.equal(bookingLinks({ ...r, channel: 'homeaway', guestAccount: '123456789' }).profile, null);
});

test('pendingOf: to-dos, then claims and unpaid charges, one line each', () => {
  assert.deepEqual(pendingOf(0, []), []);
  assert.deepEqual(pendingOf(2, [caseLine({ category: 'Early check-in', requested: 20 }), caseLine({ category: 'Damage', requested: null })]),
    ['2 open to-dos', 'Early check-in $20 — not paid yet', 'Claim open: Damage']);
});

test('mid-stay goes on the middle day at 10 AM; monthly and open-night conditions (owner, 2026-11-23)', () => {
  const tz = 'America/Chicago';
  const long = { ...stay, arrival: '2026-12-01', departure: '2026-12-31' } as typeof stay;
  assert.equal(dueAt(tpl({ trigger: 'mid_stay', offsetHours: 0 }), long, tz)!.toISOString(), '2026-12-16T16:00:00.000Z');
  assert.equal(whenWords(tpl({ trigger: 'mid_stay', offsetHours: 0 })), 'Mid-stay, 10 AM');
  assert.equal(condMet('monthly_done', long), true);
  assert.equal(condMet('monthly_done', { ...long, departure: '2026-12-20' }), false);
  assert.equal(condMet('open_done', { ...stay, openAfter: true }), true);
  assert.equal(condMet('open_done', { ...stay, openAfter: false }), false);
  assert.equal(condMet('open_done', stay), false, 'calendar not seen = no offer');
  assert.equal(condMet('charge_pending', { ...stay, chargeDue: true }), true);
  assert.equal(condMet('charge_pending', stay), false, 'nothing pending = the reminder stops');
  // Messages read as people write them: no dashes.
  for (const r of RECIPES) assert.ok(!/[—–]/.test(r.t.body), r.t.name);
  for (const r of RECIPES) assert.ok(!r.t.body.includes('{{listing}}'), `${r.t.name}: the unit name is internal`);
});

test('automations sort along the stay and group by phase', () => {
  const order = [...RECIPES].sort((a, b) => stayOrder(a.t) - stayOrder(b.t)).map(r => r.key);
  assert.deepEqual(order, ['welcome', 'pay', 'remind', 'code', 'remind2', 'howis', 'midclean', 'trash', 'bins', 'extend', 'out', 'review']);
  assert.equal(phaseOf({ trigger: 'checkin_done' }), 'before');
  assert.equal(phaseOf({ trigger: 'mid_stay' }), 'during');
  assert.equal(phaseOf({ trigger: 'after_checkout' }), 'after');
});

test('linkBySms: a link to a Vrbo guest goes by SMS (Vrbo hides links), nothing else changes', () => {
  assert.equal(linkBySms('homeaway', 'Your check-in: https://guest.example.com/s/1?sig=x'), true);
  assert.equal(linkBySms('vrboical', 'see www.example.com'), false);   // not a channel name we know as Vrbo
  assert.equal(linkBySms('VRBO', 'see www.example.com/x'), true);
  assert.equal(linkBySms('homeaway', 'Hi Suzon, see you tomorrow at 4 PM.'), false);
  assert.equal(linkBySms('airbnbOfficial', 'https://guest.example.com/s/1'), false);
});

test('vrboSplit: the Vrbo chat gets a note, the SMS is one segment with the short link', () => {
  const full = 'https://stay.kaizenguestproperties.com/guest/51234567.abcdefghijklmnopqrstuv';
  const short = 'https://stay.kaizenguestproperties.com/g/ugqk7AbCdEfGh';
  const body = `Hi Suzon, your stay starts today. Please complete your online check-in here: ${full}. See you soon!`;
  const r = vrboSplit(body, 'Suzon Martin', u => u === full ? { url: short, portal: true } : { url: u, portal: false })!;
  assert.equal(r.chat, `Hi Suzon, your stay starts today. Please complete your online check-in here: ${TEXTED}. See you soon!`);
  assert.equal(r.sms, `Hi Suzon, your Vrbo host here. Your check-in info and online check-in: ${short} Thank you!`);
  assert.ok(r.sms.length <= SMS_ONE);
  // A long name is dropped before the message grows past one segment.
  const long = vrboSplit(body, 'Maximiliana-Alexandrina', u => ({ url: u === full ? short : u, portal: true }))!;
  assert.ok(long.sms.startsWith('Hi, your Vrbo host here.') && long.sms.length <= SMS_ONE);
  assert.equal(vrboSplit('No link here.', 'Ann', u => ({ url: u, portal: false })), null);
  assert.match(vrboSplit('Pay at https://pay.example.com/x', 'Ann', u => ({ url: u, portal: false }))!.sms, /The link from our Vrbo message: https:\/\/pay\.example\.com\/x/);
});

test('weekly: the first time the weekday + hour falls inside the stay', () => {
  const tz = 'America/Chicago';
  const t = { trigger: 'weekly' as const, offsetHours: 43 }; // Monday 7 PM
  const base = { reservationId: '1', listingId: '1', listing: 'x', guest: 'A B', status: 'new' };
  // Sat 12-05 → Wed 12-09: Monday 12-07 7 PM Central = 01:00 UTC Tuesday.
  assert.equal(dueAt(t, { ...base, arrival: '2026-12-05', departure: '2026-12-09' }, tz)!.toISOString(), '2026-12-08T01:00:00.000Z');
  // Arriving Monday at 4 PM: in by 7 PM — it goes.
  assert.equal(dueAt(t, { ...base, arrival: '2026-12-07', departure: '2026-12-08' }, tz)!.toISOString(), '2026-12-08T01:00:00.000Z');
  // Leaving Monday 11 AM: gone by 7 PM; no other Monday → no moment.
  assert.equal(dueAt(t, { ...base, arrival: '2026-12-03', departure: '2026-12-07' }, tz), null);
  // Tuesday 4 PM reaches a guest arriving Tuesday (check-in 4 PM), not one leaving Tuesday at 11.
  const tue = { trigger: 'weekly' as const, offsetHours: 64 };
  assert.equal(dueAt(tue, { ...base, arrival: '2026-12-08', departure: '2026-12-10' }, tz)!.toISOString(), '2026-12-08T22:00:00.000Z');
  assert.equal(dueAt(tue, { ...base, arrival: '2026-12-06', departure: '2026-12-08' }, tz), null);
  assert.equal(whenWords(t), 'Monday, 7 PM, when the guest is in');
  assert.equal(phaseOf({ trigger: 'weekly' }), 'during');
});

test('the list: newest message first, a refresh keeps the older rows, a page knows how far back it reaches', () => {
  const r = (conversationId: string, lastAt: string | null) => ({ conversationId, lastAt });
  const merged = mergeRows([r('a', '2026-12-26T10:00:00Z'), r('old', '2026-12-01T10:00:00Z')], [r('b', '2026-12-26T11:00:00Z'), r('a', '2026-12-26T12:00:00Z'), r('none', null)]);
  assert.deepEqual(merged.map(x => x.conversationId), ['a', 'b', 'old', 'none']);
  assert.equal(merged[0]!.lastAt, '2026-12-26T12:00:00Z');
  assert.equal(pageEnd([r('a', '2026-12-26T10:00:00Z'), r('b', '2026-12-23T10:00:00Z')], 2), '2026-12-23T10:00:00Z');
  assert.equal(pageEnd([r('a', '2026-12-26T10:00:00Z')], 2), null);
});

test('search steps back: 3 months, 6, a year, two, everything', () => {
  const seen: number[] = []; for (let m: number | null = 3; m !== null; m = nextFind(m)) seen.push(m);
  assert.deepEqual(seen, [3, 6, 12, 24, 0]);
  assert.equal(findSince('2026-12-26', 3), '2026-09-26');
  assert.equal(findSince('2026-05-31', 3), '2026-02-28');
  assert.equal(findSince('2026-12-26', 0), null);
  assert.equal(findSpan(3), 'the last 3 months'); assert.equal(findSpan(24), 'the last 2 years');
});
