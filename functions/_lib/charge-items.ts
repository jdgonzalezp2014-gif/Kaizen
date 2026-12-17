/**
 * What a guest owes, one item at a time (owner, 2026-12-17: "the charges go one by one — the total, and the breakdown to edit
 * each item or remove it"). Rules in src/lib/charge-adjust.ts.
 *
 *   POST /api/payments { action: 'adjust-item', reservationId, item, amount, chargeId?, line?, reason? }
 *     amount ≥ 0.01 → the item costs that; 0 → removed; null → restored to the rule (an adjustment taken back).
 *
 * One item is one truth across every door that can ask for it, so the same pet fee never says two amounts:
 *   - a once-per-stay item (waiver, deposit, pet, a check-in extra) → `charge_adjustments` (the guest's check-in bill reads it)
 *     AND every pending request on the stay that carries it (a lone Pet fee request, a line of the Airbnb check-in request);
 *   - any other team charge (`chargeId`, item 'other', 'extra-nights'…) → that request only.
 * A request whose amount changes: the case's Requested follows, a card link's open Stripe page is expired (a new one opens at the
 * new amount); a request left at $0 is cancelled and its case dismissed. A check-in being paid by card right now: its open
 * Stripe page is expired too, so the guest pays the new bill. Every change is logged (guest_payment_actions 'adjust') and noted on the case.
 * Only what is still pending moves: something paid is refunded from Payments, never edited.
 */
import type { SqlFn } from './accounts.ts';
import { stripeCall, stripeKey } from './payouts.ts';
import { saveCaseMoney } from './claim-money.ts';
import { todayIn } from '../../src/lib/dates.ts';
import { adjustable, cleanAmount, itemKey, totalOf } from '../../src/lib/charge-adjust.ts';

const fail = (message: string, status = 400) => ({ ok: false as const, message, status });
const money = (n: number) => `$${n.toFixed(2)}`;

export interface ReqLine { label: string; amount: number; item: string | null; kind?: string }
type Row = { id: string; claim_id: string; reservation_id: string; item: string; label: string; amount: number; method: string; session_id: string | null; lines: ReqLine[] | null };

/** The lines of a pending request: its own (an Airbnb check-in, 133) or the request itself as one line. */
export const linesOf = (r: Pick<Row, 'item' | 'label' | 'amount' | 'lines'>): ReqLine[] =>
  Array.isArray(r.lines) && r.lines.length ? r.lines.map(l => ({ label: String(l.label), amount: Number(l.amount), item: l.item ?? null, kind: l.kind }))
    : [{ label: r.item === 'checkin' ? r.label.replace(/^Online check-in:\s*/i, '') : r.label, amount: Number(r.amount), item: r.item === 'checkin' ? null : r.item }];

const checkinLabel = (lines: ReqLine[]) => `Online check-in: ${lines.map(l => l.label).join(' + ')}`.slice(0, 200);

async function note(sql: SqlFn, claimId: string, body: string, who: string) {
  await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by) VALUES (1, 'claim', ${claimId}, 'note', ${body}, ${who})`;
}

/** A pending request at a new set of lines: re-priced, or cancelled when nothing is left. */
async function setRequest(sql: SqlFn, ek: string, r: Row, lines: ReqLine[], why: string, who: string): Promise<string> {
  const total = totalOf(lines);
  const k = r.session_id ? await stripeKey(sql, ek).catch(() => null) : null;
  // The guest may have the old pay page open: it stops working; the pay link opens a fresh page at the new amount.
  if (k && r.session_id) await stripeCall(k.key, 'POST', `/checkout/sessions/${r.session_id}/expire`).catch(() => null);
  if (!(total > 0)) {
    const [took] = await sql`UPDATE upsell_charges SET status = 'cancelled', cancelled_at = now(), cancelled_by = ${who}
                             WHERE account_id = 1 AND id::text = ${r.id} AND status = 'pending' RETURNING id` as unknown[];
    if (!took) return `#${r.id} had just changed — not touched`;
    await sql`UPDATE claims SET status = 'Dismissed', resolved_on = COALESCE(resolved_on, ${todayIn('America/New_York')}::date) WHERE account_id = 1 AND id::text = ${r.claim_id} AND status = 'Open'`;
    await note(sql, r.claim_id, `${why}. Nothing left to collect: request cancelled ($${Number(r.amount).toFixed(2)}).${r.method === 'rc' ? ' Withdraw it in Airbnb if it was sent.' : ''}`, who);
    return `#${r.id} cancelled`;
  }
  const label = r.item === 'checkin' ? checkinLabel(lines) : r.label;
  const keep = r.item === 'checkin' || lines.length > 1 ? JSON.stringify(lines) : null;
  const [took] = await sql`UPDATE upsell_charges SET amount = ${total}, label = ${label}, lines = ${keep}::jsonb, session_id = NULL
                           WHERE account_id = 1 AND id::text = ${r.id} AND status = 'pending' RETURNING id` as unknown[];
  if (!took) return `#${r.id} had just changed — not touched`;
  await saveCaseMoney(sql, r.claim_id, { requested: total }, who);
  await note(sql, r.claim_id, `${why}. Request now ${money(total)} (was ${money(Number(r.amount))}).${r.method === 'rc' ? ' Change it in Airbnb too if it was sent.' : ''}`, who);
  return `#${r.id} ${money(Number(r.amount))} → ${money(total)}`;
}

export async function adjustItem(sql: SqlFn, ek: string, b: Record<string, unknown>, who: string) {
  const reservationId = String(b.reservationId ?? '');
  if (!/^\d{1,20}$/.test(reservationId)) return fail('Which reservation?');
  const restore = b.amount === null;
  const amount = restore ? null : cleanAmount(b.amount);
  if (!restore && amount == null) return fail('An amount from $0 (remove) to $5,000.');
  const reason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim().slice(0, 300) : null;
  const chargeId = b.chargeId == null || b.chargeId === '' ? null : String(b.chargeId);
  if (chargeId && !/^\d{1,12}$/.test(chargeId)) return fail('Which request?');
  const rawItem = typeof b.item === 'string' ? b.item.trim().slice(0, 40) : '';
  const item = rawItem ? itemKey(rawItem) : '';
  const line = Number.isInteger(b.line) ? Number(b.line) : null;
  const once = adjustable(item);
  if (!once && !chargeId) return fail('Which item?');
  if (restore && !once) return fail('Only a check-in item can be put back — make a new charge from the case instead.');

  const rows = await sql`SELECT id::text AS id, claim_id::text AS claim_id, reservation_id, item, label, amount::float8 AS amount, method, session_id, lines
                           FROM upsell_charges WHERE account_id = 1 AND reservation_id = ${reservationId} AND status = 'pending'` as Row[];
  if (chargeId && !rows.some(r => r.id === chargeId)) return fail('That request is not pending any more — reload.', 409);

  // What the rule said before, for the log: the bill the guest last saw, or the request's line.
  const [flow] = await sql`SELECT bill, pay_session, paid_ok FROM guest_flows WHERE account_id = 1 AND reservation_id = ${reservationId}` as { bill: ReqLine[] | null; pay_session: string | null; paid_ok: boolean }[];
  const [prev] = once ? await sql`SELECT amount::float8 AS amount FROM charge_adjustments WHERE account_id = 1 AND reservation_id = ${reservationId} AND item = ${item}` as { amount: number }[] : [];
  const billLine = (flow?.bill ?? []).find(l => l.item && itemKey(l.item) === item);
  const name = billLine?.label ?? rows.flatMap(linesOf).find(l => (l.item && itemKey(l.item) === item))?.label ?? (chargeId ? linesOf(rows.find(r => r.id === chargeId)!)[line ?? 0]?.label : null) ?? item;
  const from = prev?.amount ?? billLine?.amount ?? null;
  const done: string[] = [];

  if (once) {
    if (restore) await sql`DELETE FROM charge_adjustments WHERE account_id = 1 AND reservation_id = ${reservationId} AND item = ${item}`;
    else await sql`INSERT INTO charge_adjustments (account_id, reservation_id, item, amount, reason, created_by) VALUES (1, ${reservationId}, ${item}, ${amount}, ${reason}, ${who})
                   ON CONFLICT (account_id, reservation_id, item) DO UPDATE SET amount = EXCLUDED.amount, reason = EXCLUDED.reason, created_by = EXCLUDED.created_by, created_at = now()`;
    // A check-in being paid by card at this moment would pay the old bill: its open Stripe page is expired (the guest's page makes a new one).
    if (flow && !flow.paid_ok && flow.pay_session?.startsWith('cs_')) {
      const k = await stripeKey(sql, ek).catch(() => null);
      if (k) await stripeCall(k.key, 'POST', `/checkout/sessions/${flow.pay_session}/expire`).catch(() => null);
    }
  }

  // Put back: the requests carrying it go back to the rule's amount when the bill knows it (else they keep theirs).
  const setTo = restore ? billLine?.amount ?? null : amount;
  const why = restore ? `${name} put back to the house rule` : amount === 0 ? `${name} removed${reason ? ` (${reason})` : ''}` : `${name} set to ${money(amount!)}${reason ? ` (${reason})` : ''}`;
  for (const r of rows) {
    const ls = linesOf(r);
    let changed = false;
    const next: ReqLine[] = [];
    ls.forEach((l, i) => {
      const hit = once ? !!l.item && itemKey(l.item) === item : r.id === chargeId && (line == null ? ls.length === 1 : i === line);
      if (!hit || setTo == null || Math.abs(l.amount - setTo) < 0.005) { next.push(l); return; }
      changed = true;
      if (setTo > 0) next.push({ ...l, amount: setTo });
    });
    // A request that is this item as a whole (a lone Pet fee request) or the one picked.
    if (changed) done.push(await setRequest(sql, ek, r, next, `${why} by ${who}`, who));
  }

  const text = `${name}: ${from != null ? money(from) : 'rule'} → ${restore ? 'house rule' : amount === 0 ? 'removed' : money(amount!)}${done.length ? ` · ${done.join(' · ')}` : ''}${reason ? ` — ${reason}` : ''}`;
  await sql`INSERT INTO guest_payment_actions (account_id, session_id, reservation_id, kind, amount, reason, created_by)
            VALUES (1, NULL, ${reservationId}, 'adjust', ${amount ?? 0}, ${text.slice(0, 500)}, ${who})`;
  return { ok: true as const, done };
}
