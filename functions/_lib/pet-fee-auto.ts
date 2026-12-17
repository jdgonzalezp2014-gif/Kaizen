/**
 * Pet fee, never lost (owner, 2026-12-06): an Airbnb booking that has a pet in Hostaway gets its Pet fee case opened on its own —
 * a pending Resolution Center charge (§178, method 'rc') for the house rules' tiers (`petFee`) — unless the guest already paid
 * by card, or already has a Pet fee case (the guest chose the Resolution Center in the portal, or the team opened one).
 * The case is the work list: Payments → Pending shows it, the stay page shows it to the guest as "Pay on Airbnb", the team
 * creates the request in Airbnb and marks it received. A guest who pays by card later cancels it (`dropRcItems`).
 *
 * Twice a day (8 AM, 6 PM New York; `slack_sent`), from the hourly GitHub workflow. Subrequest budget (50 a tick): a few reads for every
 * booking, and at most MAX_NEW cases per pass — the pass is freed when there were more, so the next tick carries on.
 *
 * Limit: Hostaway's own `pets` count. A guest who brings a pet without booking it shows up only through the portal's Pet extra.
 */
import { getCredentials, type SqlFn } from './accounts.ts';
import { fetchReservationDetail, fetchReservationsTouching } from './hostaway.ts';
import { saveCaseMoney } from './claim-money.ts';
import { notifyClaim } from './slack.ts';
import { addDays, todayIn, type DateStr } from '../../src/lib/dates.ts';
import { reconcilePayments } from './pay-reconcile.ts';
import { isAirbnb, petFee, SAID_PAID } from '../../src/lib/upsell-charge.ts';

export const PET_AUTO = 'Kaizen (auto pet fee)';
const MAX_NEW = 3;
const DEAD = /cancel|declin|expire|inquiry|denied|timedout/i;

export interface PetStay {
  id: string; channel: string; status: string; unitId: string | null; unitName: string | null; guest: string | null; email: string | null;
  arrival: DateStr; departure: DateStr; nights: number; pets: number;
}

/** One case + one pending Resolution Center charge for this stay. Returns the case id. */
export async function openPetFee(sql: SqlFn, ek: string, s: PetStay, amount: number, o: { notify: boolean; by?: string }): Promise<string> {
  const by = o.by ?? PET_AUTO;
  const label = s.pets > 1 ? `Pet fee × ${s.pets}` : 'Pet fee';
  const [k] = await sql`
    INSERT INTO claims (account_id, unit_id, occurred_on, category, severity, status, description, refund, created_by, reservation_id, reservation_label)
    VALUES (1, ${s.unitId}, ${todayIn('America/New_York')}, 'Pet fee', 'Low', 'Open',
            ${`${label} — $${amount.toFixed(2)} (${s.pets} pet${s.pets === 1 ? '' : 's'}, ${s.nights} night${s.nights === 1 ? '' : 's'}, the house rules' tiers). Opened by Kaizen: Hostaway shows a pet on this Airbnb booking and nothing was paid. Create the request in Airbnb's Resolution Center, then Mark received.`},
            0, ${by}, ${s.id}, ${`${s.guest ?? 'Guest'} · ${s.unitName ?? s.unitId ?? ''} · ${s.arrival} → ${s.departure}`})
    RETURNING id::text AS id` as { id: string }[];
  const claimId = k!.id;
  await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by) VALUES (1, 'claim', ${claimId}, 'status', 'Claim opened — Open', ${by})`;
  await sql`
    INSERT INTO upsell_charges (account_id, claim_id, reservation_id, unit_id, unit_name, guest, guest_email, need, label, item, amount, method, livemode, created_by)
    VALUES (1, ${claimId}::bigint, ${s.id}, ${s.unitId}, ${s.unitName}, ${s.guest}, ${s.email}, 'amount', ${label}, 'pet', ${amount}, 'rc', true, ${by})`;
  await saveCaseMoney(sql, claimId, { requested: amount, collectedVia: 'Resolution Center' }, by);
  await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by)
            VALUES (1, 'claim', ${claimId}, 'note', ${`Pet fee to collect through the Resolution Center: ${label} $${amount.toFixed(2)}. Cancelled on its own if the guest pays by card.`}, ${by})`;
  if (o.notify) await notifyClaim(sql, ek, claimId, 'opened', by).catch(() => {});
  return claimId;
}

/** Reservations the sweep would open a case for: Airbnb, alive, a pet, not over, and no Pet fee case or card payment yet. */
export async function petFeesDue(sql: SqlFn, stays: PetStay[]): Promise<{ stay: PetStay; amount: number }[]> {
  const cand = stays.filter(s => isAirbnb(s.channel) && !DEAD.test(s.status) && s.pets > 0 && petFee(s.nights, s.pets) != null);
  if (!cand.length) return [];
  const ids = cand.map(s => s.id);
  // Any Pet fee case at all (whatever its state, even dismissed or deleted: a person decided) — and any pet paid by card.
  const [cases, paid, inCheckin, adj] = await Promise.all([
    sql`SELECT DISTINCT reservation_id FROM claims WHERE account_id = 1 AND category = 'Pet fee' AND reservation_id = ANY(${ids})` as unknown as Promise<{ reservation_id: string }[]>,
    sql`SELECT reservation_id FROM guest_payments WHERE account_id = 1 AND status IN ('paid', 'held') AND reservation_id = ANY(${ids}) AND lines::text LIKE '%"pet"%'
        UNION SELECT reservation_id FROM upsell_charges WHERE account_id = 1 AND item = 'pet' AND status IN ('pending', 'paid') AND reservation_id = ANY(${ids})` as unknown as Promise<{ reservation_id: string }[]>,
    // …or a check-in Resolution Center request that already carries the pet fee (guest-rc.ts).
    sql`SELECT reservation_id FROM upsell_charges WHERE account_id = 1 AND item = 'checkin' AND status IN ('pending', 'paid') AND label LIKE '%Pet fee%' AND reservation_id = ANY(${ids})` as unknown as Promise<{ reservation_id: string }[]>,
    // …and what the team set for the pet on this stay (charge-adjust.ts): removed = never opened; an amount = that amount.
    (sql`SELECT reservation_id, amount::float8 AS amount FROM charge_adjustments WHERE account_id = 1 AND item = 'pet' AND reservation_id = ANY(${ids})` as unknown as Promise<{ reservation_id: string; amount: number }[]>).catch(() => []),
  ]);
  const set = new Map(adj.map(a => [a.reservation_id, Number(a.amount)]));
  const skip = new Set([...cases, ...paid, ...inCheckin].map(r => r.reservation_id));
  return cand.filter(s => !skip.has(s.id) && set.get(s.id) !== 0).map(s => ({ stay: s, amount: set.get(s.id) ?? petFee(s.nights, s.pets)! }));
}

/** Which of the day's two looks a moment belongs to (New York): 'am' from 8 AM, 'pm' from 6 PM, none before 8 AM. */
export function petSlot(now: Date): 'am' | 'pm' | null {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(now));
  return h >= 18 ? 'pm' : h >= 8 ? 'am' : null;
}

/** The twice-a-day look. Also keeps its own open charges honest: a cancelled booking drops them; a changed stay re-prices them. */
export async function sweepPetFees(sql: SqlFn, ek: string, opts: { force?: boolean } = {}) {
  // Twice a day (owner, 2026-12-06: "hourly is too much"): from 8 AM and from 6 PM New York, whichever call comes first.
  const today = todayIn('America/New_York');
  const slot = petSlot(new Date());
  if (!slot && !opts.force) return { skipped: 'before 8 AM' };
  const key = `petfees:${today}:${slot ?? 'forced'}`;
  if (!opts.force && !(await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${key}) ON CONFLICT DO NOTHING RETURNING key`).length) return { skipped: `already looked (${slot})` };
  try {
    const creds = await getCredentials(sql, ek);
    const res = await fetchReservationsTouching(creds, today, addDays(today, 400));
    const units = new Map((await sql`SELECT id, name FROM units WHERE account_id = 1` as unknown as { id: string; name: string }[]).map(u => [String(u.id), u.name]));
    const stays: PetStay[] = res.map(r => ({ id: r.reservationId, channel: r.channel, status: r.status, unitId: r.listingId ?? null,
      unitName: units.get(String(r.listingId)) ?? null, guest: r.guestName || null, email: r.guestEmail ?? null, arrival: r.arrival, departure: r.departure,
      nights: r.nights, pets: r.pets ?? 0 }));
    // What the guest declared in the online check-in beats Hostaway's count (guests rarely book the pet): see guest_flows.flow.party.
    const declared = await sql`SELECT reservation_id, (flow->'party'->>'pets')::int AS pets FROM guest_flows
                               WHERE account_id = 1 AND flow->'party'->>'pets' IS NOT NULL AND (flow->>'details')::boolean` as unknown as { reservation_id: string; pets: number }[];
    for (const d of declared) { const s = stays.find(x => x.id === d.reservation_id); if (s) s.pets = d.pets; }
    const result = { opened: [] as string[], cancelled: [] as string[], repriced: [] as string[], more: 0 };

    // Our own open charges: the booking was cancelled, or its nights / pets changed.
    const open = await sql`SELECT c.id::text AS id, c.claim_id::text AS claim_id, c.reservation_id, c.amount::float8 AS amount FROM upsell_charges c
                           WHERE c.account_id = 1 AND c.item = 'pet' AND c.method = 'rc' AND c.status = 'pending' AND c.created_by = ${PET_AUTO}` as unknown as { id: string; claim_id: string; reservation_id: string; amount: number }[];
    let looked = 0;
    for (const c of open) {
      let s = stays.find(x => x.id === c.reservation_id);
      // The list leaves cancelled bookings out: ask Hostaway about a charge whose booking is not in it (a few at most per pass).
      if (!s && looked++ < 5) {
        const r = await fetchReservationDetail(creds, c.reservation_id).catch(() => null);
        if (r && DEAD.test(String(r.status ?? ''))) s = { id: c.reservation_id, channel: '', status: String(r.status), unitId: null, unitName: null, guest: null, email: null, arrival: today, departure: today, nights: 1, pets: 1 };
      }
      if (!s) continue;
      if (DEAD.test(s.status) || s.pets === 0) {
        await sql`UPDATE upsell_charges SET status = 'cancelled', cancelled_at = now(), cancelled_by = ${PET_AUTO} WHERE account_id = 1 AND id::text = ${c.id} AND status = 'pending'`;
        await sql`UPDATE claims SET status = 'Dismissed', resolved_on = COALESCE(resolved_on, ${today}::date) WHERE account_id = 1 AND id::text = ${c.claim_id} AND status = 'Open'`;
        await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by) VALUES (1, 'claim', ${c.claim_id}, 'note', ${`Closed: ${DEAD.test(s.status) ? `the booking is ${s.status}` : 'Hostaway no longer shows a pet'}.`}, ${PET_AUTO})`;
        result.cancelled.push(c.reservation_id);
        continue;
      }
      // A pet fee the team edited or removed is theirs: the sweep never re-prices it.
      const [set] = await (sql`SELECT 1 AS x FROM charge_adjustments WHERE account_id = 1 AND reservation_id = ${c.reservation_id} AND item = 'pet'` as Promise<unknown[]>).catch(() => [] as unknown[]);
      if (set) continue;
      const want = petFee(s.nights, s.pets);
      if (want == null || Math.abs(want - c.amount) < 0.005) continue;
      const [said] = await sql`SELECT 1 AS x FROM work_updates WHERE subject = 'claim' AND subject_id = ${c.claim_id} AND body LIKE ${SAID_PAID + '%'} LIMIT 1`;
      if (said) continue; // the guest says they already sent it: the team settles that by hand
      await sql`UPDATE upsell_charges SET amount = ${want} WHERE account_id = 1 AND id::text = ${c.id} AND status = 'pending'`;
      await saveCaseMoney(sql, c.claim_id, { requested: want }, PET_AUTO);
      await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by) VALUES (1, 'claim', ${c.claim_id}, 'note', ${`The stay changed (${s.nights} nights, ${s.pets} pet${s.pets === 1 ? '' : 's'}): $${c.amount.toFixed(2)} → $${want.toFixed(2)}.`}, ${PET_AUTO})`;
      result.repriced.push(c.reservation_id);
    }

    // The same twice-a-day look reconciles every open request with the money already in (pay-reconcile.ts): a request
    // the guest paid another way is cancelled; anything else is listed in red on Payments.
    const rec = await reconcilePayments(sql).catch(e => ({ cancelled: [] as string[], flagged: 0, error: e instanceof Error ? e.message : String(e) }));
    Object.assign(result, { reconciled: rec });
    const due = await petFeesDue(sql, stays);
    for (const d of due.slice(0, MAX_NEW)) { await openPetFee(sql, ek, d.stay, d.amount, { notify: true }); result.opened.push(d.stay.id); }
    result.more = Math.max(0, due.length - MAX_NEW);
    if (result.more) await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${key}`; // the next tick carries on
    return result;
  } catch (e) {
    await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${key}`;
    throw e;
  }
}
