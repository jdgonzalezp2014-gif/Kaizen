/**
 * Sales & Growth → Pipeline (owner, 2026-12-19): owners Kaizen wants to manage properties for. Pure: the stages, the
 * CSV Grok hands over (headers, aliases, phones), and the follow-up cadence. The screen and /api/sales draw on it.
 *
 * Why stages are these: a management deal is won on a revenue number the owner believes, seen in person. So the
 * pipeline is built around two milestones — the proposal (our projected income for THEIR house) and the walkthrough —
 * and everything before them exists to get there fast. Most deals are lost to no follow-up, not to a "no": the cadence
 * keeps every lead with a next date until it answers, says no, or goes to Nurture.
 */
import { parseCsv } from './repo-import.ts';
import { addDays } from './dates.ts';

export type Stage = 'new' | 'contacting' | 'qualified' | 'proposal' | 'walkthrough' | 'contract' | 'won' | 'nurture' | 'lost';

export const STAGES: { key: Stage; label: string; goal: string }[] = [
  { key: 'new', label: 'New', goal: 'First call the same day it arrives — speed wins the first conversation.' },
  { key: 'contacting', label: 'Contacting', goal: 'Call, voicemail, text, email on the cadence until they answer.' },
  { key: 'qualified', label: 'Qualified', goal: 'Talked: the house fits, they decide, they have a reason and a timeline.' },
  { key: 'proposal', label: 'Proposal', goal: 'Their house\'s projected income vs. what they make now — sent and walked through.' },
  { key: 'walkthrough', label: 'Walkthrough', goal: 'Meeting at the property booked or done.' },
  { key: 'contract', label: 'Contract', goal: 'Agreement sent; objections answered; a signing date.' },
  { key: 'won', label: 'Won', goal: 'Signed — hand to onboarding.' },
  { key: 'nurture', label: 'Nurture', goal: 'Not now. A date to come back, and a light touch until then.' },
  { key: 'lost', label: 'Lost', goal: 'No, with the reason — the reasons tell us what to fix.' },
];
export const OPEN_STAGES: Stage[] = ['new', 'contacting', 'qualified', 'proposal', 'walkthrough', 'contract'];
export const isStage = (s: unknown): s is Stage => STAGES.some(x => x.key === s);
export const stageLabel = (s: string) => STAGES.find(x => x.key === s)?.label ?? s;

export const LOST_REASONS = ['Not interested', 'Wrong number', 'Already has a manager', 'Wants long-term tenant', 'HOA / city rules',
  'Sold or rented', 'Numbers did not work', 'Went with someone else', 'No answer after cadence'];

export const OUTCOMES = [
  { key: 'no-answer', label: 'No answer' },
  { key: 'voicemail', label: 'Left voicemail' },
  { key: 'connected', label: 'Talked' },
  { key: 'callback', label: 'Call back later' },
  { key: 'not-interested', label: 'Not interested' },
  { key: 'wrong-number', label: 'Wrong number' },
] as const;
export type Outcome = typeof OUTCOMES[number]['key'];

/**
 * The CSV Grok hands over. Canonical header first, then the names a model or a sheet tends to use instead. Only a
 * phone or an address is required: a row with neither cannot be worked.
 */
export const COLUMNS: { key: string; label: string; aliases: string[] }[] = [
  { key: 'owner_name', label: 'owner_name', aliases: ['name', 'owner', 'contact', 'contact_name', 'full_name', 'landlord'] },
  { key: 'phone', label: 'phone', aliases: ['phone_number', 'mobile', 'cell', 'telephone', 'tel', 'contact_phone'] },
  { key: 'email', label: 'email', aliases: ['email_address', 'mail'] },
  { key: 'address', label: 'address', aliases: ['street', 'street_address', 'property_address', 'property'] },
  { key: 'city', label: 'city', aliases: ['town'] },
  { key: 'zip', label: 'zip', aliases: ['zipcode', 'zip_code', 'postal_code'] },
  { key: 'property_type', label: 'property_type', aliases: ['type', 'home_type'] },
  { key: 'beds', label: 'beds', aliases: ['bedrooms', 'br'] },
  { key: 'baths', label: 'baths', aliases: ['bathrooms', 'ba'] },
  { key: 'listing_type', label: 'listing_type', aliases: ['for', 'status', 'rent_or_sale', 'list'] },
  { key: 'listing_kind', label: 'listing_kind', aliases: ['lead_type', 'category', 'source_kind'] },
  { key: 'furnished', label: 'furnished', aliases: ['is_furnished', 'furniture'] },
  { key: 'price_drops', label: 'price_drops', aliases: ['price_cuts', 'reductions', 'price_reductions'] },
  { key: 'contact_role', label: 'contact_role', aliases: ['role', 'contact_type', 'listed_by'] },
  { key: 'contact_company', label: 'contact_company', aliases: ['brokerage', 'company', 'agency'] },
  { key: 'asking', label: 'asking', aliases: ['price', 'rent', 'asking_rent', 'asking_price', 'list_price'] },
  { key: 'days_listed', label: 'days_listed', aliases: ['days_on_market', 'dom', 'days_on_zillow'] },
  { key: 'listing_url', label: 'listing_url', aliases: ['url', 'link', 'zillow_url', 'source_url'] },
  { key: 'fit_score', label: 'fit_score', aliases: ['score', 'rating', 'priority'] },
  { key: 'fit_reason', label: 'fit_reason', aliases: ['reason', 'why', 'notes_ai'] },
  { key: 'notes', label: 'notes', aliases: ['note', 'comments'] },
];

export const csvTemplate = () =>
  COLUMNS.map(c => c.label).join(',') + '\n' +
  'Jane Doe,(214) 555-0134,,123 Elm St,Frisco,75034,house,4,3,rent,agent,yes,2,agent,Example Realty,2800,45,https://www.zillow.com/homedetails/example,10,"Furnished 4 bed in Frisco, 45 days for rent, 2 price cuts",\n';

const norm = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** Header row → which column each field comes from. Unknown headers are ignored (and named, so nothing is lost silently). */
export function mapHeaders(header: string[]): { map: Record<string, number>; unknown: string[] } {
  const map: Record<string, number> = {};
  const unknown: string[] = [];
  header.forEach((raw, i) => {
    const h = norm(raw);
    if (!h) return;
    const col = COLUMNS.find(c => c.key === h || c.aliases.includes(h));
    if (col && map[col.key] == null) map[col.key] = i; else if (!col) unknown.push(raw.trim());
  });
  return { map, unknown };
}

/** US numbers only (the market is Texas): 10 digits, or 11 starting with 1 → +1XXXXXXXXXX. Anything else → ''. */
export function normalizePhone(raw: string | null | undefined): string {
  const d = String(raw ?? '').replace(/\D/g, '');
  const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  return ten.length === 10 && /^[2-9]\d{2}[2-9]/.test(ten) ? `+1${ten}` : '';
}
export const showPhone = (e164: string) => {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
};

const num = (s: string | undefined) => {
  if (s == null || !s.trim()) return null;
  const n = Number(s.replace(/[$,\s]/g, '').replace(/\/(mo|month)$/i, ''));
  return Number.isFinite(n) ? n : null;
};

export interface LeadIn {
  owner_name: string | null; phone: string; phone_raw: string | null; email: string | null;
  address: string | null; city: string | null; zip: string | null; property_type: string | null;
  beds: number | null; baths: number | null; listing_type: 'rent' | 'sale' | null; listing_kind: string | null;
  furnished: boolean | null; price_drops: number | null; contact_role: 'owner' | 'agent' | 'manager' | 'unknown' | null;
  contact_company: string | null; asking: number | null;
  days_listed: number | null; listing_url: string | null; fit_score: number | null; fit_reason: string | null; notes: string | null;
}

/** Address as a dedupe key when a row has no phone: lower-case, no punctuation, common words shortened. */
export const addressKey = (a: string | null) => (a ?? '').toLowerCase().replace(/[.,#]/g, ' ')
  .replace(/\bstreet\b/g, 'st').replace(/\bdrive\b/g, 'dr').replace(/\bavenue\b/g, 'ave').replace(/\broad\b/g, 'rd')
  .replace(/\blane\b/g, 'ln').replace(/\bcourt\b/g, 'ct').replace(/\s+/g, ' ').trim();

const listingType = (v: string | null) => !v ? null : /rent|lease/i.test(v) ? 'rent' : /sale|sell/i.test(v) ? 'sale' : null;
const yesNo = (v: string | null) => !v ? null : /^(y|yes|true|1|furnished|partly|partial)/i.test(v.trim()) ? true
  : /^(n|no|false|0|unfurnished)/i.test(v.trim()) ? false : null;
const role = (v: string | null): LeadIn['contact_role'] => !v ? null : /agent|realtor|broker|listing/i.test(v) ? 'agent'
  : /owner|fsbo|frbo|landlord/i.test(v) ? 'owner' : /manag/i.test(v) ? 'manager' : 'unknown';

/** CSV text → leads ready to store, plus what was skipped and why. Duplicates inside the file keep the first row. */
export function readLeadsCsv(text: string): { leads: LeadIn[]; skipped: { row: number; why: string }[]; unknown: string[] } {
  const rows = parseCsv(text.replace(/^﻿/, '')).filter(r => r.some(c => c.trim()));
  if (!rows.length) return { leads: [], skipped: [], unknown: [] };
  const { map, unknown } = mapHeaders(rows[0]!);
  if (map.phone == null && map.address == null) {
    return { leads: [], skipped: [{ row: 1, why: 'No "phone" or "address" column in the header row.' }], unknown };
  }
  const leads: LeadIn[] = [];
  const skipped: { row: number; why: string }[] = [];
  const seen = new Set<string>();
  rows.slice(1).forEach((r, i) => {
    const get = (k: string) => { const v = map[k] != null ? r[map[k]!]?.trim() : ''; return v ? v : null; };
    const phoneRaw = get('phone');
    const phone = normalizePhone(phoneRaw);
    const address = get('address');
    if (!phone && !address) { skipped.push({ row: i + 2, why: phoneRaw ? `Phone "${phoneRaw}" is not a US number, and no address.` : 'No phone and no address.' }); return; }
    const key = phone || `a:${addressKey(address)}`;
    if (seen.has(key)) { skipped.push({ row: i + 2, why: 'Same phone or address as an earlier row.' }); return; }
    seen.add(key);
    const score = num(get('fit_score') ?? undefined);
    const days = num(get('days_listed') ?? undefined);
    leads.push({
      owner_name: get('owner_name'), phone, phone_raw: phoneRaw, email: get('email')?.toLowerCase() ?? null,
      address, city: get('city'), zip: get('zip'), property_type: get('property_type')?.toLowerCase() ?? null,
      beds: num(get('beds') ?? undefined), baths: num(get('baths') ?? undefined), listing_kind: get('listing_kind'),
      listing_type: listingType(get('listing_type')), furnished: yesNo(get('furnished')),
      price_drops: (() => { const d = num(get('price_drops') ?? undefined); return d == null ? null : Math.max(0, Math.round(d)); })(),
      contact_role: role(get('contact_role')), contact_company: get('contact_company'),
      asking: num(get('asking') ?? undefined), days_listed: days == null ? null : Math.round(days),
      listing_url: /^https?:\/\//i.test(get('listing_url') ?? '') ? get('listing_url') : null,
      fit_score: score == null ? null : Math.max(0, Math.min(10, Math.round(score))),
      fit_reason: get('fit_reason'), notes: get('notes'),
    });
  });
  return { leads, skipped, unknown };
}

/**
 * Follow-up cadence: days after the first touch for touch 2, 3, … — dense at first (most answers come in the first
 * week), then spaced. After the last one without an answer the lead goes to Nurture with a date 60 days out.
 */
export const CADENCE = [1, 2, 2, 3, 4, 6, 7];
export const NURTURE_DAYS = 60;

/** What logging a touch does to the lead: attempts, the next date, and a stage it should move to (if any). */
export function afterTouch(lead: { stage: Stage; attempts: number }, outcome: Outcome, today: string, callbackOn?: string | null):
  { attempts: number; next_at: string | null; stage: Stage; lost_reason?: string } {
  const open = OPEN_STAGES.includes(lead.stage);
  if (outcome === 'not-interested') return { attempts: lead.attempts, next_at: null, stage: 'lost', lost_reason: 'Not interested' };
  if (outcome === 'wrong-number') return { attempts: lead.attempts, next_at: null, stage: 'lost', lost_reason: 'Wrong number' };
  if (outcome === 'connected') {
    return { attempts: 0, next_at: callbackOn ?? addDays(today, 2), stage: lead.stage === 'new' || lead.stage === 'contacting' ? 'qualified' : lead.stage };
  }
  if (outcome === 'callback') return { attempts: 0, next_at: callbackOn ?? addDays(today, 1), stage: lead.stage === 'new' ? 'contacting' : lead.stage };
  // no answer / voicemail
  const attempts = lead.attempts + 1;
  const stage: Stage = lead.stage === 'new' ? 'contacting' : lead.stage;
  if (open && (stage === 'contacting') && attempts > CADENCE.length) {
    return { attempts, next_at: addDays(today, NURTURE_DAYS), stage: 'nurture' };
  }
  return { attempts, next_at: addDays(today, CADENCE[Math.min(attempts - 1, CADENCE.length - 1)]!), stage };
}

/** Due state of a lead's next touch, for the card's mark. */
export function dueState(next: string | null, today: string): 'overdue' | 'today' | 'later' | 'none' {
  if (!next) return 'none';
  return next < today ? 'overdue' : next === today ? 'today' : 'later';
}

/**
 * The first text (owner, call of 2026-12-13): name the days on market — it shows we looked at THEIR home — and offer one
 * easy thing: a free income estimate. Two versions, because Zillow mostly shows the listing agent, and an agent hears
 * "your seller earns while it sits, you keep the listing", not "give us the house". Short (2 segments at most), no
 * links in the owner version until they answer (carriers filter cold texts with links), always the opt-out.
 */
export const DEFAULT_INTRO_OWNER = 'Hi {first_name}, this is {sender} with Kaizen Guest Properties. I saw your home on {street} has been on the market '
  + '{days} days. We manage short-term rentals in {city} at no upfront cost to you. Want a free income estimate for it? Reply STOP to opt out.';
export const DEFAULT_INTRO_AGENT = 'Hi {first_name}, {sender} with Kaizen Guest Properties. Saw your listing on {street} ({days} days). If your client '
  + 'wants income while it sits, we run it as a managed short-term rental and you keep the listing. Open to a quick call? Reply STOP to opt out.';

export interface IntroCtx { sender: string | null; showcase_url: string | null; booking_url: string | null }
export const firstName = (n: string | null) => {
  const w = (n ?? '').trim().split(/\s+/)[0] ?? '';
  return /^[A-Za-z][A-Za-z'-]+$/.test(w) && !/^(the|llc|inc|realty|owner)$/i.test(w) ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : '';
};
const street = (a: string | null) => (a ?? '').split(',')[0]!.replace(/^\d+\s+/, '').trim();

/** Fill a template for one lead. A placeholder with no value is dropped cleanly ("Hi ," never goes out). */
export function fillIntro(tpl: string, l: Pick<LeadIn, 'owner_name' | 'address' | 'city' | 'days_listed'>, c: IntroCtx): string {
  const vals: Record<string, string> = {
    first_name: firstName(l.owner_name), street: street(l.address) || 'your street', city: l.city?.trim() || 'the area',
    days: l.days_listed != null ? String(l.days_listed) : 'a while', sender: c.sender?.trim() || 'the team',
    link: c.showcase_url ?? '', booking: c.booking_url ?? '',
  };
  return tpl.replace(/\{(\w+)\}/g, (_, k: string) => vals[k] ?? '')
    .replace(/\bHi\s+,/g, 'Hi,').replace(/\(\s*\)/g, '').replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,?!])/g, '$1').trim();
}
export const pickIntro = (role: string | null, owner: string, agent: string) => role === 'agent' || role === 'manager' ? agent : owner;

/** A reply that means "stop texting me" — the lead is marked Do not contact at once. */
export const isOptOut = (text: string) => /^\s*(stop|stopall|unsubscribe|cancel|end|quit|remove me)\b/i.test(text);

/**
 * What to learn on the first call (call of 2026-12-13): we manage only empty homes, for owners who want income, not a
 * project. Disqualify early: lives there, not the decider, or "wants to check on it themselves".
 */
export const QUALIFY: { key: string; q: string; options: string[] }[] = [
  { key: 'occupancy', q: 'Who lives there now?', options: ['Vacant', 'Tenant', 'Owner lives there'] },
  { key: 'decider', q: 'Do they decide?', options: ['Yes', 'With partner', 'No — agent / other'] },
  { key: 'furnished', q: 'Furnished?', options: ['Yes', 'Partly', 'No'] },
  { key: 'portfolio', q: 'How many properties?', options: ['1', '2–4', '5+'] },
  { key: 'motivation', q: 'Why open to it?', options: ['Losing money', 'Not renting / selling', 'Tired of managing', 'Curious'] },
  { key: 'timeline', q: 'When?', options: ['Now', '1–3 months', 'Later'] },
  { key: 'hoa', q: 'HOA rules on short stays?', options: ['None', 'Allows', 'Unknown', 'Bans'] },
  { key: 'fit', q: 'How do they come across?', options: ['Wants income, hands-off', 'Hands-on / emotional'] },
];
/** Red flags from the answers — shown on the lead, never decided for the closer. */
export function qualFlags(q: Record<string, string>): string[] {
  const f: string[] = [];
  if (q.occupancy === 'Owner lives there') f.push('Owner lives there');
  if (q.decider === 'No — agent / other') f.push('Not the decider');
  if (q.hoa === 'Bans') f.push('HOA bans short stays');
  if (q.fit === 'Hands-on / emotional') f.push('Hands-on owner');
  return f;
}

export const APPT_KINDS = [{ key: 'call', label: 'Call', minutes: 30 }, { key: 'visit', label: 'Walkthrough', minutes: 60 }] as const;
