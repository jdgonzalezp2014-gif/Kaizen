/**
 * Online check-in (guests module, 2026-11-15): the steps a guest completes before the door code and the house
 * manual open — the boss's reference is Hostop's portal (docs/modules/guests.md, "Reference: Hostop demo").
 * Owner's cut: the guest's name, email, phone and party come from the Hostaway reservation (confirm, never retype);
 * identity verification is a placeholder until Truvi vs Stripe Identity is decided; one payment at the end
 * (protection + paid extras) through Stripe — demo only for now. Pure: no fetch, no React.
 */
import { kindOf } from './unit-access.ts';
import { petFee } from './upsell-charge.ts';
import { adjustLines } from './charge-adjust.ts';
import { UPSELLS, nights, APPROVAL_NOTE, needsApproval, priceOf, quote, availability, allowedTime, minutesOf, type Choice, type GuestStay, type UpsellKind } from './guest-portal.ts';

/** Protection values depend on what is rented: a room is not a house (owner, 2026-11-15). Per listing in the Repository. */
export type UnitType = 'room' | 'apartment' | 'house';
/**
 * `waiver.price` is what this stay pays, by its length (owner, 2026-11-26): `base` under 7 nights, `week` from 7 nights,
 * `month` from 28 nights (a monthly stay). One fee per stay — no per-night rate any more.
 */
export interface Protection { waiver: { price: number; base: number; week: number; month: number; cap: number }; deposit: { hold: number } }

/** From this many nights the week price applies, and from MONTH_NIGHTS the monthly one. */
export const WEEK_NIGHTS = 7, MONTH_NIGHTS = 28;
/** Owner, 2026-11-26, every listing: waiver $55 / $75 (7+ nights) / $99 (monthly) — was $12 a night, $60 minimum. Deposit $350 (2026-11-23). House cap $1,500 since 2027 (was $3,000 — bookedCap). */
const STANDARD = { base: 55, week: 75, month: 99, hold: 350 };
const tiers = (cap: number) => ({ base: STANDARD.base, week: STANDARD.week, month: STANDARD.month, cap });
export const PROTECTION_DEFAULTS: Record<UnitType, { waiver: { base: number; week: number; month: number; cap: number }; deposit: { hold: number } }> = {
  room: { waiver: tiers(1000), deposit: { hold: STANDARD.hold } },
  apartment: { waiver: tiers(1500), deposit: { hold: STANDARD.hold } },
  house: { waiver: tiers(1500), deposit: { hold: STANDARD.hold } },
};

export interface ProtectionOverride { waiverBase?: number | null; waiverWeek?: number | null; waiverMonth?: number | null; waiverCap?: number | null; depositHold?: number | null }

/**
 * Owner, 2026-12-31: the house cap went $3,000 → $1,500 for new bookings only. A stay booked before 2027 (Central) keeps the
 * $3,000 it was shown, unless its record sets a cap of its own.
 */
const CAP_SINCE = '2027-01-01 06:00:00', OLD_HOUSE_CAP = 3000;
export function bookedCap(type: UnitType | null | undefined, o: ProtectionOverride, bookedAt: unknown): ProtectionOverride {
  const at = typeof bookedAt === 'string' ? bookedAt.replace('T', ' ') : '';
  return (type ?? 'house') === 'house' && o.waiverCap == null && /^\d{4}-\d{2}-\d{2}/.test(at) && at < CAP_SINCE ? { ...o, waiverCap: OLD_HOUSE_CAP } : o;
}

/**
 * The terms of the two options, in full (owner, 2026-12-31, after a guest asked for them in writing) — one text for the
 * protection step ("Read full terms") and the guest AI. The waiver takes accidents and regular extra mess; theft and biohazard never.
 */
export function protectionTerms(p: Protection): { waiver: string[]; deposit: string[] } {
  const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
  return {
    waiver: [
      `Covers accidental damage and regular extra cleaning, up to ${usd(p.waiver.cap)}, when you tell us before check-out.`,
      'Does not cover theft, intentional damage or gross negligence, biohazard cleaning (such as blood, vomit or human or pet waste), smoking, pet damage, parties or rule violations, lost keys, or costs above the limit. You remain responsible for these.',
      'The waiver is non-refundable and is not insurance.',
    ],
    deposit: [
      `A temporary ${usd(p.deposit.hold)} hold on your card, not a charge. We would only use it for damage, excessive mess or house rule charges. Normal wear and tear is on us.`,
      'If something comes up, we will send you photos and the cost first. Otherwise, the full amount is released after check-out, and your bank may take 5 to 7 business days to show it.',
      'Theft, biohazard cleaning and costs above the deposit are not limited to the deposit amount and may be charged separately.',
    ],
  };
}

/** The waiver for a stay of `nights`, by tier. */
export const waiverFor = (w: { base: number; week: number; month: number }, nights: number) =>
  nights >= MONTH_NIGHTS ? w.month : nights >= WEEK_NIGHTS ? w.week : w.base;

/** The unit type's defaults, with whatever the listing sets on top (a blank field keeps the default), for a stay of `nights`. */
export function protectionFor(type: UnitType, o: ProtectionOverride = {}, nights = 1): Protection {
  const d = PROTECTION_DEFAULTS[type];
  const n = (v: number | null | undefined, def: number) => (v != null && Number.isFinite(v) && v >= 0 ? v : def);
  const w = { base: n(o.waiverBase, d.waiver.base), week: n(o.waiverWeek, d.waiver.week), month: n(o.waiverMonth, d.waiver.month) };
  return { waiver: { price: waiverFor(w, Math.max(1, Math.round(nights))), ...w, cap: n(o.waiverCap, d.waiver.cap) }, deposit: { hold: n(o.depositHold, d.deposit.hold) } };
}

/**
 * A listing whose record sets both the deposit and the waiver (under 7 nights) to $0 asks for no damage protection: the
 * check-in has no protection step (owner, 2026-12-13: CL 1125). A blank keeps the defaults, so only an explicit 0 turns it off.
 */
export const protectionOff = (p: Protection) => p.deposit.hold === 0 && p.waiver.base === 0;

/**
 * The record's unit type (Guest portal, migration 110) and protection values — Fees since 2026-11-23 (migration 122):
 * Refundable damage deposit, Damage waiver (`waiver_price`, the base: under 7 nights); `waiver_week` / `waiver_month` when a
 * record sets them. Blanks keep the defaults. `insurance_fee` (the old per-night rate) is no longer read (2026-11-26).
 */
export function portalFrom(vals: Record<string, unknown> | null | undefined): { unitType: UnitType | null; protection: ProtectionOverride } {
  const num = (v: unknown) => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.replace(/[$,\s]/g, '')) : NaN; return Number.isFinite(n) && n >= 0 ? n : null; };
  const t = typeof vals?.unit_type === 'string' ? vals.unit_type.toLowerCase() : '';
  // Blank Unit type → the record's existing Property type (Apartment, House, Condo, Private room…), so nothing is typed twice.
  const pt = typeof vals?.property_type === 'string' ? vals.property_type.toLowerCase() : '';
  const fromPt: UnitType | null = /room/.test(pt) ? 'room' : /apartment|condo|loft|studio|flat/.test(pt) ? 'apartment' : /house|home|villa|townhouse|cottage|cabin/.test(pt) ? 'house' : null;
  return {
    unitType: t === 'room' || t === 'apartment' || t === 'house' ? t : fromPt,
    protection: { waiverBase: num(vals?.waiver_price), waiverWeek: num(vals?.waiver_week), waiverMonth: num(vals?.waiver_month), waiverCap: num(vals?.waiver_cap),
      depositHold: num(vals?.damage_deposit) ?? num(vals?.deposit_hold) },
  };
}

/**
 * An Airbnb stay (owner, 2026-11-23): pays its check-in and extras on Airbnb (Resolution Center) first, card second.
 */
export const channelCovers = (s: Pick<GuestStay, 'channel'>) => s.channel === 'airbnb';
/**
 * Owner, 2026-11-26: "None of them" is gone — every guest picks the waiver or the deposit. A stay that already finished its
 * check-in with "none" (Airbnb, 2026-11-23..26) keeps it, so its door code does not lock again.
 */
const protectionDone = (f: Pick<Flow, 'protection'>, s: Pick<GuestStay, 'channel' | 'checkedIn'>) =>
  f.protection === 'waiver' || f.protection === 'deposit' || (f.protection === 'none' && channelCovers(s) && !!s.checkedIn);

/** A phone number as the guest typed it → +E.164 (10 digits = US/Canada), or null when it cannot be one. */
export function cleanPhone(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const plus = v.trim().startsWith('+'), d = v.replace(/\D/g, '');
  if (!plus && d.length === 10) return `+1${d}`;
  if (!plus && d.length === 11 && d.startsWith('1')) return `+${d}`;
  return plus && d.length >= 8 && d.length <= 15 ? `+${d}` : null;
}

/** An email as typed → trimmed and lower-cased, or null when it is not one. */
export const cleanEmail = (v: unknown) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) && v.trim().length <= 200 ? v.trim().toLowerCase() : null;

/** The guest's arrival time as shown ("6:30 PM", or LATE_ARRIVAL) — picked on a sliding strip (owner, 2026-11-16). */
export type Arrival = string;
export const LATE_ARRIVAL = 'After midnight';
/** Who is coming, as the guest confirms it in check-in (owner, 2026-12-06): the real party, not only what the booking says. */
export interface Party { adults: number; children: number; infants: number; pets: number }
export const PARTY_MAX = { people: 16, infants: 6, pets: 2 };
/** The guest's answer, else what Hostaway has — held to what the house and the form allow. */
export function partyOf(f: Pick<Flow, 'party'>, s: Pick<GuestStay, 'guest' | 'guests' | 'maxGuests'>): Party {
  const n = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
  const raw = f.party ?? (s.guest ? { adults: s.guest.adults, children: s.guest.children, infants: s.guest.infants, pets: s.guest.pets } : { adults: s.guests || 1, children: 0, infants: 0, pets: 0 });
  const cap = s.maxGuests && s.maxGuests > 0 ? s.maxGuests : PARTY_MAX.people;
  const adults = Math.min(Math.max(1, n(raw.adults)), cap);
  return { adults, children: Math.min(n(raw.children), cap - adults), infants: Math.min(n(raw.infants), PARTY_MAX.infants), pets: Math.min(n(raw.pets), PARTY_MAX.pets) };
}
export interface Flow {
  details: boolean;
  /** Adults / children / infants / pets the guest confirmed at "Your details". Pets are charged in the bill (the house rules' tiers). */
  party?: Party | null;
  arrival: Arrival | null;
  /** The mobile number the guest confirmed or typed at check-in (owner, 2026-11-23: Airbnb's number does not work) — +E.164. */
  phone?: string | null;
  /** The email the guest confirmed or corrected at check-in. */
  email?: string | null;
  /** "Something is wrong" on the booking details: what the guest wrote. The real link opens a task for the team. */
  changeAsk?: string | null;
  identity: boolean;
  protection: 'waiver' | 'deposit' | 'none' | null;
  rules: boolean;
  /** Extras picked during check-in, with the guest's choice (time, …). */
  extras: Partial<Record<UpsellKind, Choice>>;
  extrasSeen: boolean;
  paid: boolean;
  /** Nights added by a paid extension (extendStay) — the stay's dates follow it. */
  extended?: { before: number; after: number } | null;
  /** What Stripe says was paid today (shown as the confirmation). */
  paidTotal?: number | null;
  /**
   * Airbnb (owner, 2026-11-23: "Airbnb is preferred"): the check-in paid through Airbnb's Resolution Center — set by the
   * server only. `said` = the guest tapped "I already paid" (the step counts; the team checks Airbnb and marks it received).
   */
  rc?: { id: string; amount: number; said: boolean; received: boolean } | null;
}
/** The check-in answers kept in the tab while the guest is on Stripe Checkout (the page reloads when they come back). */
export const FLOW_KEY = 'kaizen-guest-flow';
/** The Stripe Identity session id, kept in the tab while the guest is on Stripe's page. */
export const VS_KEY = 'kaizen-guest-vs';
export const newFlow = (): Flow => ({ details: false, arrival: null, identity: false, protection: null, rules: false, extras: {}, extrasSeen: false, paid: false });
/** A finished check-in (the demo's "checked in" stay). */
export const doneFlow = (): Flow => ({ details: true, arrival: '6:00 PM', identity: true, protection: 'waiver', rules: true, extras: {}, extrasSeen: true, paid: true });

/** Extras offered inside check-in — charged with the one payment (owner, 2026-11-17: nothing waits for an OK). */
export const FLOW_EXTRAS: UpsellKind[] = ['early-checkin', 'late-checkout', 'mid-clean', 'parking', 'welcome'];

export type StepKey = 'details' | 'identity' | 'protection' | 'rules' | 'extras' | 'pay';
export interface Step { key: StepKey; title: string; sub: string; done: boolean; required: boolean }

/** Owner, 2026-11-23: the ID + selfie step stays hidden until Stripe Identity is approved and the flow finished — flip to true to bring it back. */
export const IDENTITY_STEP_ON = false;

/** The steps in order. Extras are optional; Pay shows only when something is charged or held. */
export function steps(f: Flow, s: GuestStay, p: Protection, now: Date = new Date()): Step[] {
  const out: Step[] = [
    { key: 'details', title: 'Your details', sub: 'Confirm who is staying', done: f.details, required: true },
    ...(IDENTITY_STEP_ON ? [{ key: 'identity' as const, title: 'Identity', sub: 'ID and a quick selfie', done: f.identity, required: true }] : []),
    ...(protectionOff(p) ? [] : [{ key: 'protection' as const, title: 'Damage protection', sub: 'Waiver or deposit', done: protectionDone(f, s), required: true }]),
    { key: 'rules', title: 'House rules', sub: 'Read and agree', done: f.rules, required: true },
    { key: 'extras', title: 'Extras', sub: 'Optional', done: f.extrasSeen, required: false },
  ];
  if (bill(f, s, p, now).lines.length) out.push({ key: 'pay', title: 'Review and pay', sub: 'One payment, then you are in', done: f.paid, required: true });
  return out;
}

export const progress = (st: Step[]) => { const r = st.filter(x => x.required); return { done: r.filter(x => x.done).length, of: r.length }; };
/** The next step to do: the first required one not done (extras once, before paying). */
export function nextStep(st: Step[]): StepKey | null {
  for (const x of st) if (!x.done && (x.required || x.key === 'extras')) return x.key;
  return null;
}

/** `item` = the upsell kind, `waiver` or `deposit` — what the books record the line as (guest-payments.ts). */
export interface BillLine { label: string; amount: number; kind: 'charge' | 'hold'; note?: string; item?: string }
const cents = (n: number) => Math.round(n * 100) / 100;

/** What the one payment covers: charges today and a hold that is released after check-out. */
export function bill(f: Flow, s: GuestStay, p: Protection, now: Date = new Date()): { lines: BillLine[]; today: number; hold: number } {
  const lines: BillLine[] = [];
  if (f.protection === 'waiver' && !protectionOff(p)) lines.push({ label: 'Damage waiver', amount: p.waiver.price, kind: 'charge', item: 'waiver', note: `Covers up to $${p.waiver.cap.toLocaleString('en-US')}` });
  if (f.protection === 'deposit' && !protectionOff(p)) lines.push({ label: 'Security deposit', amount: p.deposit.hold, kind: 'hold', item: 'deposit', note: 'Held on your card, released after check-out' });
  for (const k of FLOW_EXTRAS) {
    const c = f.extras[k];
    const u = UPSELLS.find(x => x.kind === k);
    if (!c || !u) continue;
    const q = quote(s, u, c);
    // Not offered any more (a turnover came up since it was picked): it drops off the bill.
    if (q == null || !availability(s, u, now).ok || !allowedTime(s, u, c.time, now)) continue;
    lines.push({ label: u.title, amount: q, kind: 'charge', item: k, note: c.time ? (k === 'early-checkin' ? `From ${c.time}` : `Until ${c.time}`) + (needsApproval(s, u, now) ? ` · ${APPROVAL_NOTE}` : '') : undefined });
  }
  // A pet declared in "Your details" is charged here, once (owner, 2026-12-06): the tiers every house's rules state, per stay.
  const pets = f.details && f.party ? partyOf(f, s).pets : 0;
  const pf = pets > 0 && !s.petPaid && !s.notOffered?.includes('pet') ? petFee(nights(s), pets) : null;
  if (pf != null) lines.push({ label: pets > 1 ? `Pet fee × ${pets}` : 'Pet fee', amount: pf, kind: 'charge', item: 'pet', note: 'Once per stay, from the house rules' });
  // The team's adjustments (charge-adjust.ts, owner 2026-12-17): an item edited takes its amount, a removed one leaves the bill.
  const adj = adjustLines(lines, s.adjust);
  const sum = (k: BillLine['kind']) => cents(adj.lines.filter(l => l.kind === k).reduce((a, l) => a + l.amount, 0));
  return { lines: adj.lines, today: sum('charge'), hold: sum('hold') };
}

/** Which extras the stay can take during check-in (the calendar and the stay length still decide). */
export function flowExtras(s: GuestStay) {
  return FLOW_EXTRAS.filter(k => !s.notOffered?.includes(k)).map(k => UPSELLS.find(u => u.kind === k)!).filter(u => availability(s, u).ok && priceOf(s, u) != null)
    .map(u => ({ u }));
}

/** The entry details (door code, Wi-Fi, guide): every required step done, then the release time. */
export function entry(f: Flow, s: GuestStay, p: Protection, now: Date): { open: true } | { open: false; why: 'steps' | 'release'; at?: string } {
  if (nextStep(steps(f, s, p, now).filter(x => x.required)) != null) return { open: false, why: 'steps' };
  if (!s.guideReleaseAt || Date.parse(s.guideReleaseAt) > now.getTime()) return { open: false, why: 'release', at: s.guideReleaseAt ?? undefined };
  return { open: true };
}

/**
 * House rules as short items (title + one line) from the Repository's free text: one per line or bullet;
 * "Title: detail" or "Title — detail" splits; a long line keeps its first sentence as the title.
 */
export function rulesList(text: string | null | undefined): { title: string; detail: string }[] {
  if (!text) return [];
  return text.split(/\r?\n|•|·(?=\s)|;\s+|(?<=\.)\s+(?=[A-Z])/).map(l => l.replace(/^\s*(?:[-*–]|\d+[.)])\s*/, '').trim()).filter(l => l.length > 1)
    .map(l => {
      const m = /^(.{3,48}?)\s*(?::|\s—\s|\s-\s)\s*(.+)$/.exec(l);
      if (m) return { title: m[1]!.trim(), detail: m[2]!.trim() };
      return { title: l.replace(/\.$/, ''), detail: '' };
    }).slice(0, 12);
}

/** The demo house's rules (Repository text shape) — what shows when a listing has none filled. */
export const SAMPLE_RULES = [
  'Check-out by 11:00 AM: so the team can get the home ready for the next guest',
  'Quiet hours 10 PM – 8 AM: please respect the neighbours',
  'No smoking indoors: a $250 cleaning fee applies',
  'No parties or events: only registered guests stay overnight',
  'Pets with approval only: a pet fee is added to the stay',
].join('\n');


/**
 * The door code the guest sees, read from the Repository's Lock type (owner, 2026-11-15 — never set per house in the portal):
 * a smart lock → the reservation's own Hostaway code, else the record's "Guest check-in code" (Preston: Hostaway has none);
 * fob / keys → no code, the guide's steps are the way in. No lock type → whatever code exists.
 */
/** Access Fob / Keys houses have no guest door code by design: the guide's steps (lockbox) are the way in. */
export function noDoorCode(lockType: string | null | undefined): boolean {
  const k = kindOf(String(lockType ?? '').trim() || null);
  return k === 'fob' || k === 'keys';
}

export function doorCodeFor(lockType: string | null | undefined, guestCode: string | null | undefined, reservationCode: string | null | undefined): string | null {
  const t = (v: string | null | undefined) => { const x = String(v ?? '').trim(); return x && !/^none$/i.test(x) ? x : null; };
  const k = kindOf(t(lockType));
  if (k === 'fob' || k === 'keys') return null;
  return t(reservationCode) ?? t(guestCode);
}

/** Arrival times to slide through: from check-in to 11:30 PM every 30 minutes, then "After midnight". */
export function arrivalTimes(checkInTime: string): string[] {
  const start = minutesOf(checkInTime) ?? 16 * 60;
  const out: string[] = [];
  for (let m = Math.ceil(start / 30) * 30; m < 24 * 60; m += 30) {
    const h = Math.floor(m / 60), mm = m % 60;
    out.push(`${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`);
  }
  return [...out, LATE_ARRIVAL];
}
