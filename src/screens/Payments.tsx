/**
 * Guest Services → Payments (owner, 2026-11-26): what each guest paid in the portal and whether it was set up, refunds,
 * deposits released or kept, the team's charges and their cancellations, how many online check-ins were completed with
 * which protection, and which listings have Hostaway's refundable deposit on. Server: functions/_lib/payments-desk.ts.
 */
import { createContext, Fragment, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getPayments, paymentAction } from '../api.ts';
import { money2 } from '../lib/format.ts';
import { chargesOf, collectedOf, eventText, holdDaysLeft, paymentState, PAY_TYPES, periodOf, share, tally, typeOf, type PayEvent, type PayState, type PayType, type ProtectionPick } from '../lib/payments-desk.ts';
import type { GuestPayment } from '../lib/guest-payments.ts';
import { Hint } from '../components/Hint.tsx';
import { Icon } from '../components/Icon.tsx';
import { chargeBadge, CONFLICT_BADGE, conflictText, depositBadge, paymentBadge, type Badge, type Conflict } from '../lib/payments-match.ts';
import { Modal } from '../components/Modal.tsx';
import { setParams } from '../components/useUrlState.ts';
import { StayPop, type StayPerms } from './Inbox.tsx';

/** Opens a reservation in a pop-up (owner, 2026-11-29: "so as not to keep changing page"); null = go to the Inbox as before. */
const StayOpen = createContext<((reservationId: string) => void) | null>(null);

/**
 * Owner, 2026-11-27: the guest's name opens their stay's conversation; 2026-11-29: in a pop-up over this page (chat + stay card),
 * where the Inbox may be opened. Ctrl-click → the Inbox in a new tab, as Slack's ?r= links do.
 */
function GuestLink({ name, reservationId }: { name: string | null; reservationId: string | null | undefined }) {
  const pop = useContext(StayOpen);
  if (!reservationId) return <>{name ?? '—'}</>;
  const href = `?tab=inbox&r=${encodeURIComponent(reservationId)}`;
  return <a href={href} title="Open the stay's conversation" onClick={e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (pop) pop(reservationId);
    else { setParams({ tab: 'inbox', r: reservationId }, { whole: true }); dispatchEvent(new PopStateEvent('popstate')); }
  }}>{name ?? 'guest'}</a>;
}

export type DeskPayment = GuestPayment & { createdAt: string; followUps: { id: string; status: string; done: boolean }[]; hold: number; holdEndsOn: string | null; refundable: number;
  /** Refunds made from Kaizen; an older server sends none. */ refunds?: { amount: number; reason: string | null; at: string; by: string }[];
  /** Everything given back on it, dated (136); when a hold was let go, and whether Stripe did it after 7 days. */
  history?: PayEvent[]; releasedAt?: string | null; lapsed?: boolean };
type Charge = { id: string; claim_id: string; reservation_id: string; unit_name: string | null; guest: string | null; label: string; item: string | null; amount: number;
  status: 'pending' | 'paid' | 'cancelled'; method: string; created_by: string; created_at: string; paid_at: string | null; cancelled_at: string | null; cancelled_by: string | null;
  /** The Airbnb request's own link, pasted by the team (131); null = the Resolution Center list. */ rc_url: string | null };
type Action = { id: string; session_id: string; kind: 'refund' | 'release' | 'capture' | 'adjust' | 'lapse'; amount: number; reason: string | null; created_by: string; created_at: string;
  guest: string | null; unit_name: string | null; livemode: boolean | null };
type Checkin = { reservationId: string; listingId: string | null; source: string; completedAt: string; pick: ProtectionPick; depositOn: boolean | null };
type Listing = { id: string; name: string; deposit: number | null; picks: ProtectionPick[] };
export type Pending = { key: string; reservationId: string; chargeId: string | null; guest: string | null; unit: string | null; what: string;
  amount: number | null; method: 'rc' | 'card'; since: string; said: boolean; rcUrl?: string | null; claimId?: string | null; types?: PayType[]; lastReminder: { at: string; by: string } | null; draft: string;
  /** One item a line (owner, 2026-12-17); an older server sends none. */ lines?: PendLine[]; hold?: number };
export type PendLine = { item: string | null; label: string; amount: number; was?: number; hold?: boolean; removed?: boolean; line?: number; editable: boolean; dup?: string };
export interface Overview { days: number | null; payments: DeskPayment[]; pending: Pending[]; charges: Charge[]; actions: Action[]; checkins: Checkin[]; listings: Listing[]; hostawayRead: boolean;
  /** Requests already paid another way, kinds paid twice (payments-match.ts); an older server sends none. */ conflicts?: Conflict[];
  /** Deposits with the card saved and the hold to come, or refused (137). */ deposits?: Deposit[] }
/** A stay's deposit (deposit_holds): the online check-in saves the card, the clock holds it near check-out and lets it go after. */
export type Deposit = { id: string; reservation_id: string | null; unit_name: string | null; guest: string | null; livemode: boolean; amount: number;
  hold_on: string; release_on: string; status: 'scheduled' | 'held' | 'failed' | 'cancelled' | 'done'; payment_intent: string | null; error: string | null;
  todo_id: string | null; created_at: string };

/** Deposits as one short line each — the stay card and Payments. */
export function DepositLines({ rows, guestCol }: { rows: Deposit[]; guestCol?: (d: Deposit) => ReactNode }) {
  return <ul className="ix-pays">{rows.map(d => { const b = depositBadge(d); return <li key={d.id}><div className="ix-pay">
    <PayBadge b={b} detail={b.detail} />{guestCol && <span>{guestCol(d)}</span>}
    {d.todo_id && <small> · to-do #{d.todo_id}</small>}{!d.livemode && <span className="g-pill"> Test</span>}
  </div></li>; })}</ul>;
}
/** A stay's requests as the CRM card lists them — paid and cancelled too. */
export type StayCharge = Pick<Charge, 'id' | 'claim_id' | 'label' | 'item' | 'amount' | 'status' | 'method' | 'created_by' | 'created_at' | 'paid_at' | 'cancelled_at' | 'cancelled_by'>;

/**
 * One status language for guest money (owner, 2026-12-10: "different colours for what was cancelled and what was paid"), as
 * payment desks show it: icon + word + colour, never colour alone. Green paid · blue held on the card · amber owed ·
 * red needs a person · grey nothing owed (cancelled, refunded, released).
 */
export function PayBadge({ b, detail }: { b: Badge; detail?: string | null }) {
  return <span className={`pay-st ${b.tone}`} title={detail ?? undefined}><Icon n={b.icon} /> {b.word}{detail ? <small> · {detail}</small> : null}</span>;
}

const day = (iso: string | null) => iso ? iso.slice(0, 10) : '—';
/** Today in New York, YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const STATES: { key: PayState | 'all'; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'done', label: '✓ Done' }, { key: 'open', label: '○ Not done' }, { key: 'back', label: '↺ Refunded / cancelled' }];
const chargeState = (c: { status: string }): PayState => c.status === 'paid' ? 'done' : c.status === 'pending' ? 'open' : 'back';
const who = (email: string | null) => email ? email.split('@')[0] : '—';

/** The state badge of a payment: a hold's last days and a lapse told apart (2026-12-24). */
export const payBadgeOf = (p: DeskPayment) => paymentBadge(p.status, p.status === 'held' ? false : !!p.lapsed,
  p.status === 'held' && p.holdEndsOn ? holdDaysLeft(p.holdEndsOn, today()) : null);

export type Ask = { kind: 'refund' | 'release' | 'keep'; p: DeskPayment; /** One item refunded on its own: its amount and name. */ line?: { label: string; amount: number } } | { kind: 'cancel-charge'; c: Charge };

/**
 * What a payment paid, one item a line with its amount (owner, 2026-12-17: "the breakdown in the reservation and in payments").
 * Paid things are never edited: an item is refunded on its own (↺), the refund's reason starts with its name so the line shows it.
 */
export function PayLines({ p, canAct, onRefund }: { p: DeskPayment; canAct: boolean; onRefund: (line: { label: string; amount: number }) => void }) {
  const refunded = (label: string) => (p.refunds ?? []).find(r => r.reason?.startsWith(`${label}:`));
  return <ul className="pend-lines">{p.lines.map((l, i) => {
    const back = refunded(l.label);
    // One item alone: the payment's own Refund… is the same thing.
    const can = canAct && !l.hold && !back && p.status === 'paid' && p.refundable + 1e-9 >= l.amount && p.lines.filter(x => !x.hold).length > 1;
    return <li key={i} className={back ? 'off' : undefined}>
      <span>{l.label}</span>
      <span className="n">{back ? <s>{money2(l.amount)}</s> : money2(l.amount)}{l.hold ? ' hold' : ''}</span>
      <span className="pend-act">{back ? <small className="note" title={`${back.reason ?? ''} · ${back.by} · ${back.at.slice(0, 10)}`}>↺ refunded {money2(back.amount)}</small>
        : can ? <button type="button" className="chip sm" title={`Refund ${l.label} only`} onClick={() => onRefund({ label: l.label, amount: l.amount })}>↺ Refund</button> : null}</span>
    </li>;
  })}
    {/* What was given back, dated and signed (owner, 2026-12-24) — a release made in Stripe's own dashboard shows only its date. */}
    {(p.history ?? []).filter(e => e.kind !== 'refund' || !p.lines.some(l => e.reason?.startsWith(`${l.label}:`))).map((e, i) =>
      <li key={`h${i}`} className="off"><small className="note" title={e.reason ?? undefined}>{eventText(e)}</small></li>)}
    {p.status === 'released' && !(p.history ?? []).some(e => e.kind === 'release' || e.kind === 'lapse') && p.releasedAt &&
      <li className="off"><small className="note">○ Released · {p.releasedAt.slice(0, 10)}</small></li>}
  </ul>;
}

type Tab = 'payments' | 'pending' | 'charges' | 'log' | 'listings';
/** Toggle one key in a multi-pick filter (owner, 2026-12-03: "see several things at once"); empty = all. */
const flip = <T,>(set: Set<T>, k: T) => { const n = new Set(set); if (n.has(k)) n.delete(k); else n.add(k); return n; };

export function Payments({ canAct, stay }: { canAct: boolean; /** May open the Inbox: the guest's name opens the stay in a pop-up. */ stay?: StayPerms }) {
  const [popId, setPopId] = useState<string | null>(null);
  const [days, setDays] = useState<number | null>(30);
  const [from, setFrom] = useState(() => today().slice(0, 8) + '01');
  const [to, setTo] = useState(today);
  const [types, setTypes] = useState<Set<PayType>>(new Set());
  const [states, setStates] = useState<Set<PayState>>(new Set());
  const [tab, setTab] = useState<Tab>('payments');
  const custom = days == null ? periodOf(from, to) : null;
  const span = days != null ? `last ${days} days` : custom ? `${custom.from} to ${custom.to}` : 'this period';
  const [data, setData] = useState<Overview | null>(null);
  const [err, setErr] = useState('');
  const [tests, setTests] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (days == null && !custom) return;
    setData(null);
    getPayments(days != null ? { days } : custom!).then(r => { if (r.ok) { setData(r); setErr(''); } else setErr(r.message ?? 'Could not read the payments.'); }).catch(e => setErr(String(e)));
  }, [days, custom?.from, custom?.to, n]);

  const filtered = types.size > 0 || states.size > 0;
  const v = useMemo(() => {
    if (!data) return null;
    const now = today();
    const kinds = [...types];
    const hasType = (ts: PayType[]) => !types.size || ts.some(t => types.has(t));
    const inState = (st: PayState) => !states.size || states.has(st);
    const lineTypes = (p: DeskPayment) => p.lines.map(l => typeOf(l.item, l.label));
    const chargeType = (c: Charge) => typeOf(c.item, c.label);
    /** What a payment brought in for the picked kinds (all of it with none picked) — kinds are separate lines, so they add up. */
    const got = (p: DeskPayment) => kinds.length ? kinds.reduce((s, t) => s + collectedOf(p, t), 0) : collectedOf(p);
    const pays = data.payments.filter(p => (tests || p.livemode) && hasType(lineTypes(p)) && inState(paymentState(p, now)));
    const charges = data.charges.filter(c => hasType([chargeType(c)]) && inState(chargeState(c)));
    // Pending is owed now, whatever the period; a check-in bill names its kinds (an older server sends none: kept).
    const pending = data.pending.filter(p => inState('open') && (!types.size || !p.types || hasType(p.types)));
    const bySession = new Map(data.payments.map(p => [p.id, p]));
    const t = tally(data.checkins.map(c => c.pick));
    const on = tally(data.checkins.filter(c => c.depositOn === true).map(c => c.pick));
    const off = tally(data.checkins.filter(c => c.depositOn === false).map(c => c.pick));
    const log = !inState('back') ? [] : [
      ...data.actions.filter(a => { const p = bySession.get(a.session_id); return !types.size || (p ? hasType(lineTypes(p)) : false); }).map(a => ({ at: a.created_at, what: a.kind === 'refund' ? '↺ Refund' : a.kind === 'release' ? '○ Deposit released' : a.kind === 'adjust' ? '✎ Item changed' : a.kind === 'lapse' ? '○ Hold lapsed (Stripe)' : '✓ Deposit kept',
        guest: a.guest, unit: a.unit_name, amount: a.amount, by: a.created_by, why: a.reason, test: a.livemode === false })),
      ...data.charges.filter(c => c.status === 'cancelled' && hasType([chargeType(c)])).map(c => ({ at: c.cancelled_at ?? c.created_at, what: '✕ Charge cancelled',
        guest: c.guest, unit: c.unit_name, amount: c.amount, by: c.cancelled_by ?? '', why: c.label, test: false })),
    ].sort((a, b) => b.at.localeCompare(a.at));
    const withDeposit = data.listings.filter(l => (l.deposit ?? 0) > 0).length;
    // The view's sums: a card charge the team made is paid through the portal too (guest_payments) — counted there once;
    // an Airbnb RC charge only here. Held deposits are not money in yet.
    const live = pays.filter(p => p.livemode);
    const inRange = (iso: string) => !custom || (iso.slice(0, 10) >= custom.from && iso.slice(0, 10) <= custom.to);
    const done = live.filter(p => paymentState(p, now) === 'done' && inRange(p.createdAt));
    const rcPaid = charges.filter(c => c.status === 'paid' && c.method === 'rc');
    const collected = done.reduce((s, p) => s + got(p), 0) + rcPaid.reduce((s, c) => s + c.amount, 0);
    const openPays = live.filter(p => paymentState(p, now) === 'open');
    const owed = pending.reduce((s, p) => s + (p.amount ?? 0), 0);
    const back = log.filter(a => !a.test);

    // By listing (owner, 2026-12-03: "how each one is earning"): what came in per listing and kind, same money as Collected.
    const idByName = new Map(data.listings.map(l => [l.name, l.id]));
    const rows = new Map<string, { name: string; total: number; by: Partial<Record<PayType, number>>; n: number }>();
    const add = (key: string, name: string, kind: PayType, amount: number) => {
      if (!(amount > 0)) return;
      const r = rows.get(key) ?? { name, total: 0, by: {}, n: 0 };
      r.total += amount; r.by[kind] = (r.by[kind] ?? 0) + amount; rows.set(key, r);
    };
    for (const p of done) {
      const key = p.unitId ?? idByName.get(p.unitName ?? '') ?? `name:${p.unitName ?? '—'}`;
      for (const k of PAY_TYPES.map(x => x.key)) if (!kinds.length || types.has(k)) add(key, p.unitName ?? '—', k, collectedOf(p, k));
      const r = rows.get(key); if (r) r.n++;
    }
    for (const c of rcPaid) {
      const key = idByName.get(c.unit_name ?? '') ?? `name:${c.unit_name ?? '—'}`;
      add(key, c.unit_name ?? '—', chargeType(c), c.amount);
      const r = rows.get(key); if (r) r.n++;
    }
    for (const l of data.listings) if (!rows.has(l.id)) rows.set(l.id, { name: l.name, total: 0, by: {}, n: 0 });
    const byListing = [...rows.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    const cols = PAY_TYPES.filter(k => byListing.some(r => (r.by[k.key] ?? 0) > 0));
    const checkinsOf = new Map<string, number>();
    for (const c of data.checkins) if (c.listingId) checkinsOf.set(c.listingId, (checkinsOf.get(c.listingId) ?? 0) + 1);

    return { pays, charges, pending, t, on, off, log, withDeposit, byListing, cols, checkinsOf, idByName,
      sum: { collected, doneN: done.length + rcPaid.length, openN: pending.length + openPays.length, owed,
        heldN: openPays.filter(p => p.status === 'held').length, setupN: openPays.filter(p => p.status !== 'held').length,
        back: back.reduce((s, a) => s + a.amount, 0), backN: back.length } };
  }, [data, tests, types, states, custom?.from, custom?.to]);

  const none = (what: string) => <p className="note">{what}{filtered ? ' with these filters' : ''}, {span}.</p>;
  const TABS: { key: Tab; label: string; count?: number }[] = [
    { key: 'payments', label: 'Payments', count: v?.pays.length }, { key: 'pending', label: 'Pending', count: v?.pending.length },
    { key: 'charges', label: 'Team charges', count: v?.charges.length }, { key: 'log', label: 'Refunds & cancellations', count: v?.log.length },
    { key: 'listings', label: 'By listing' }];

  return (
    <StayOpen.Provider value={stay ? setPopId : null}>
    <section>
      <div className="row-controls">
        <h1>Payments <Hint>What guests paid in the portal (card, through Stripe) or on Airbnb, and what was done with it. Pick the period
          and, if you want, one or more kinds and states (none picked = all). Every refund or deposit action is re-read from Stripe and
          listed under Refunds &amp; cancellations with who did it and why.</Hint></h1>
        <span className="rb-spacer" />
        {[7, 30, 90].map(d => <button key={d} className={days === d ? 'chip active' : 'chip'} onClick={() => setDays(d)}>{d} days</button>)}
        <button className={days == null ? 'chip active' : 'chip'} onClick={() => setDays(null)}>Custom</button>
        {days == null && <>
          <input type="date" className="date-in" aria-label="From" value={from} max={to} onChange={e => setFrom(e.target.value)} />
          <span className="note">to</span>
          <input type="date" className="date-in" aria-label="To" value={to} min={from} onChange={e => setTo(e.target.value)} />
        </>}
      </div>
      <div className="row-controls">
        <span className="seg" role="group" aria-label="Kinds of charge">
          {PAY_TYPES.map(k => <button key={k.key} aria-pressed={types.has(k.key)} className={types.has(k.key) ? 'chip active' : 'chip'}
            onClick={() => setTypes(x => flip(x, k.key))}>{k.label}</button>)}
        </span>
        <span className="seg" role="group" aria-label="States">
          {STATES.filter(x => x.key !== 'all').map(x => <button key={x.key} aria-pressed={states.has(x.key as PayState)}
            className={states.has(x.key as PayState) ? 'chip active' : 'chip'} onClick={() => setStates(y => flip(y, x.key as PayState))}>{x.label}</button>)}
        </span>
        {filtered && <button className="chip" onClick={() => { setTypes(new Set()); setStates(new Set()); }}>✕ Clear</button>}
        <Hint>Tap as many kinds and states as you want; none picked = all. The period picks what was paid, charged, refunded or checked in
          between those days (New York days, both included); Pending, held deposits and charges not paid yet always show — they are
          still to do. A kind keeps the payments with a line of that kind and the sums count only those lines. Done = paid and set up in
          Hostaway (a deposit released or lapsed counts as done); Not done = owed, deposit still held, or the set-up to-do open;
          Refunded / cancelled = money given back or a charge called off.</Hint>
      </div>
      {days == null && !custom && <p className="banner error">Pick a start day on or before the end day (two years at most).</p>}
      {err && <p className="banner error">{err}</p>}
      {!data || !v ? (!err && <p className="note loading-dot">Reading</p>) : <>
        <dl className="strip">
          <div><dt>✓ Collected</dt><dd>{money2(v.sum.collected)}<small>{v.sum.doneN} done · {span}</small></dd></div>
          <div><dt>○ Not done</dt><dd>{v.sum.openN}<small>{v.sum.owed > 0 ? `${money2(v.sum.owed)} owed · ` : ''}{v.sum.setupN} to set up · {v.sum.heldN} held</small></dd></div>
          <div><dt>↺ Refunded / cancelled</dt><dd>{money2(v.sum.back)}<small>{v.sum.backN} {v.sum.backN === 1 ? 'action' : 'actions'}</small></dd></div>
          <div><dt>Check-ins completed</dt><dd>{v.t.completed}<small>{share(v.t.waiver, v.t.completed)} waiver · {share(v.t.deposit, v.t.completed)} deposit</small></dd></div>
        </dl>

        {!!data.conflicts?.length && <div className="card pay-conflicts">
          <h2><PayBadge b={{ tone: 'bad', icon: 'alert', word: `Needs a look · ${data.conflicts.length}` }} /> <Hint>Kaizen matches every request for
            money with what each stay already paid, by any way (card in the portal, Airbnb's Resolution Center, a request marked
            received). <b>Already paid</b>: a request is still open for something the guest paid — cancel it and do not create it in
            Airbnb (twice a day Kaizen cancels these by itself when it is an Airbnb request). <b>Paid twice</b>: the same thing came in
            twice — check both and refund one.</Hint></h2>
          <ConflictList rows={data.conflicts} charges={data.charges} payments={data.payments} canAct={canAct} onCancel={c => setAsk({ kind: 'cancel-charge', c })} />
        </div>}

        <div className="row-controls">
          <span className="seg" role="tablist" aria-label="Payments section">
            {TABS.map(x => <button key={x.key} role="tab" aria-selected={tab === x.key} className={tab === x.key ? 'chip active' : 'chip'}
              onClick={() => setTab(x.key)}>{x.label}{x.count ? ` · ${x.count}` : ''}</button>)}
          </span>
        </div>

        {tab === 'pending' && <div className="card">
          <h2>Pending <Hint>What a guest still owes: a damage waiver, deposit or extra picked in the online check-in and not paid by card,
            and every charge not paid yet (an Airbnb stay's check-in bill is a Resolution Center request). "Says paid" = the guest tapped
            "I already paid" on Airbnb: check the Resolution Center and mark it received in its case. <b>Remind</b> opens a message to the
            guest with their check-in link — read it, change it if needed, and send; it goes through the stay's Hostaway conversation
            and shows in the CRM.</Hint></h2>
          {!v.pending.length ? <p className="note">Nothing pending{filtered ? ' with these filters' : ''}.</p> : <PendingTable rows={v.pending} canAct={canAct} onDone={() => setN(x => x + 1)} />}
        </div>}

        {tab === 'payments' && !!data.deposits?.length && <div className="card">
          <h2>Deposits to hold <Hint>The online check-in saves the guest's card for the security deposit; nothing is held that day.
            Kaizen places the hold when it protects the check-out (the arrival day, or 4 days before check-out on a longer stay) and lets
            it go 2 days after check-out, unless a damage case is open on the stay. Refused by the bank → "not held" and an urgent to-do:
            contact the guest. A placed hold is listed under Payments with Release / Keep… as before.</Hint></h2>
          <DepositLines rows={data.deposits} guestCol={d => <><GuestLink name={d.guest} reservationId={d.reservation_id} /> <small>{d.unit_name ?? ''}</small></>} />
        </div>}
        {tab === 'payments' && <div className="card">
          <div className="row-controls">
            <h2>Payments <Hint>One row per payment, newest first; held deposits stay listed whatever their date. "Set up" is the to-do
              Kaizen makes when a guest buys an extra (early check-in, late check-out, pet…): the team changes Hostaway and tells the
              cleaner, then ticks it. A hold lasts about 7 days — after "Hold ends" Stripe lets it go by itself and nothing can be kept.
              Keeping part of a deposit charges that part; the rest goes back to the guest at once.</Hint></h2>
            <span className="rb-spacer" />
            <label className="chip"><input type="checkbox" checked={tests} onChange={e => setTests(e.target.checked)} /> Show test</label>
          </div>
          {!v.pays.length ? none('No payments') : (
            <div className="table-wrap">
              <table className="money-table">
                <thead><tr><th>Day</th><th>Guest</th><th>Unit</th><th>Items</th><th className="n">Amount</th><th>State</th><th>Set up</th>{canAct && <th />}</tr></thead>
                <tbody>{v.pays.map(p => (
                  <tr key={p.id} className={p.status === 'refunded' || p.status === 'released' ? 'is-void' : undefined}>
                    <td>{p.paidOn}</td><td><GuestLink name={p.guest} reservationId={p.reservationId} /></td><td>{p.unitName ?? '—'}</td>
                    <td><PayLines p={p} canAct={canAct} onRefund={line => setAsk({ kind: 'refund', p, line })} /></td>
                    <td className="n">{money2(p.amount)}{p.refunded > 0 && <small> −{money2(p.refunded)}</small>}</td>
                    <td><PayBadge b={payBadgeOf(p)} detail={p.holdEndsOn ? `hold ends ${p.holdEndsOn}` : p.releasedAt ? p.releasedAt.slice(0, 10) : null} />{!p.livemode && <span className="g-pill"> Test</span>}</td>
                    <td>{p.followUps.length ? p.followUps.map(t => <span key={t.id}>{t.done ? '✓' : '!'} #{t.id} {t.done ? 'done' : 'pending'} </span>) : '—'}</td>
                    {canAct && <td>
                      {p.status === 'held' && <><button className="chip" onClick={() => setAsk({ kind: 'release', p })}>Release</button>
                        <button className="chip" onClick={() => setAsk({ kind: 'keep', p })}>Keep…</button></>}
                      {p.refundable > 0 && <button className="chip" onClick={() => setAsk({ kind: 'refund', p })}>Refund…</button>}
                    </td>}
                  </tr>))}</tbody>
              </table>
            </div>
          )}
        </div>}

        {tab === 'charges' && <div className="card">
          <h2>Team charges <Hint>Charges the team made from a case (a pay link or Airbnb's Resolution Center). Pending = not paid yet;
            Cancel closes the pay link. Once paid, Kaizen sets Hostaway up by itself. A paid card charge is refunded in Payments.</Hint></h2>
          {!v.charges.length ? none('No team charges') : <div className="table-wrap">
            <table className="money-table">
              <thead><tr><th>Made</th><th>Guest</th><th>Unit</th><th>What</th><th>How</th><th className="n">Amount</th><th>State</th>{canAct && <th />}</tr></thead>
              <tbody>{v.charges.map(c => (
                <tr key={c.id} className={c.status === 'cancelled' ? 'is-void' : undefined}>
                  <td>{day(c.created_at)}</td><td><GuestLink name={c.guest} reservationId={c.reservation_id} /></td><td>{c.unit_name ?? '—'}</td><td>{c.label}</td>
                  <td>{c.method === 'rc' ? <RcLink url={c.rc_url} /> : 'Card link'}</td><td className="n">{money2(c.amount)}</td>
                  <td><PayBadge b={chargeBadge(c.status)} detail={c.status === 'paid' ? day(c.paid_at) : c.status === 'cancelled' ? who(c.cancelled_by) : null} /></td>
                  {canAct && <td>{c.status === 'pending' && <button className="chip" onClick={() => setAsk({ kind: 'cancel-charge', c })}>Cancel</button>}</td>}
                </tr>))}</tbody>
            </table>
          </div>}
        </div>}

        {tab === 'log' && <div className="card">
          <h2>Refunds &amp; cancellations <Hint>Everything given back or called off from Kaizen in the period: refunds, deposits
            released or kept, team charges cancelled. A refund made in Stripe's own dashboard shows on the payment's amount, not here.</Hint></h2>
          {!v.log.length ? none('Nothing refunded or cancelled') : (
            <div className="table-wrap">
              <table className="money-table">
                <thead><tr><th>When</th><th>What</th><th>Guest</th><th>Unit</th><th className="n">Amount</th><th>By</th><th>Why</th></tr></thead>
                <tbody>{v.log.map((a, i) => (
                  <tr key={i}><td>{day(a.at)}</td><td>{a.what}{a.test && <span className="g-pill"> Test</span>}</td><td>{a.guest ?? '—'}</td><td>{a.unit ?? '—'}</td>
                    <td className="n">{money2(a.amount)}</td><td>{who(a.by)}</td><td>{a.why ?? '—'}</td></tr>))}</tbody>
              </table>
            </div>
          )}
        </div>}

        {tab === 'listings' && <>
          <div className="card">
            <h2>Earnings by listing <Hint>What each listing brought in during the period from the portal and Airbnb charges — the same money
              as Collected above (done payments, refunds taken off; held deposits are not money in). One column per kind that earned
              something; the kind filter narrows it. Check-ins = online check-ins completed in the period.</Hint></h2>
            <div className="table-wrap">
              <table className="money-table">
                <thead><tr><th>Listing</th><th className="n">Collected</th>{v.cols.map(k => <th key={k.key} className="n">{k.label}</th>)}<th className="n">Payments</th><th className="n">Check-ins</th></tr></thead>
                <tbody>{v.byListing.map(r => {
                  const id = v.idByName.get(r.name);
                  return <tr key={r.name}>
                    <td>{r.name}</td><td className="n">{r.total > 0 ? money2(r.total) : '—'}</td>
                    {v.cols.map(k => <td key={k.key} className="n">{r.by[k.key] ? money2(r.by[k.key]!) : '—'}</td>)}
                    <td className="n">{r.n || '—'}</td><td className="n">{(id && v.checkinsOf.get(id)) || '—'}</td>
                  </tr>;
                })}</tbody>
                <tfoot><tr><td>Total</td><td className="n">{money2(v.byListing.reduce((s, r) => s + r.total, 0))}</td>
                  {v.cols.map(k => <td key={k.key} className="n">{money2(v.byListing.reduce((s, r) => s + (r.by[k.key] ?? 0), 0))}</td>)}
                  <td className="n">{v.byListing.reduce((s, r) => s + r.n, 0)}</td><td className="n">{v.t.completed}</td></tr></tfoot>
              </table>
            </div>
          </div>
          <details className="card">
            <summary>Hostaway deposit by listing <span className="note">{data.hostawayRead ? `${v.withDeposit} on · ${data.listings.length - v.withDeposit} off` : '! Hostaway could not be read'}</span></summary>
            <p className="note">Hostaway's own "Refundable damage deposit" per active listing, read now, and the check-ins' picks in the period
              ("None" = Airbnb check-ins before the option was removed on 2026-11-26).</p>
            <div className="table-wrap">
              <table className="money-table">
                <thead><tr><th>Listing</th><th>Hostaway deposit</th><th className="n">Check-ins</th><th className="n">Waiver</th><th className="n">Deposit</th><th className="n">None</th></tr></thead>
                <tbody>{[...data.listings].sort((a, b) => (b.deposit ?? 0) - (a.deposit ?? 0) || a.name.localeCompare(b.name)).map(l => {
                  const t = tally(l.picks);
                  return <tr key={l.id}>
                    <td>{l.name}</td>
                    <td>{l.deposit == null ? '? Not read' : l.deposit > 0 ? `✓ On · ${money2(l.deposit)}` : '— Off'}</td>
                    <td className="n">{t.completed || '—'}</td><td className="n">{t.waiver || '—'}</td><td className="n">{t.deposit || '—'}</td><td className="n">{t.none || '—'}</td>
                  </tr>;
                })}</tbody>
                <tfoot>
                  <tr><td>Deposit on</td><td /><td className="n">{v.on.completed}</td><td className="n">{v.on.waiver}</td><td className="n">{v.on.deposit}</td><td className="n">{v.on.none}</td></tr>
                  <tr><td>Deposit off</td><td /><td className="n">{v.off.completed}</td><td className="n">{v.off.waiver}</td><td className="n">{v.off.deposit}</td><td className="n">{v.off.none}</td></tr>
                </tfoot>
              </table>
            </div>
          </details>
        </>}
      </>}
      {ask && <ActionDialog ask={ask} onClose={() => setAsk(null)} onDone={() => { setAsk(null); setN(x => x + 1); }} />}
      {popId && stay && <StayPop reservationId={popId} perms={stay} onClose={() => { setPopId(null); setN(x => x + 1); }} />}
    </section>
    </StayOpen.Provider>
  );
}

/** The exceptions, one line each: what, whose, and the button that settles it. */
function ConflictList({ rows, charges, payments, canAct, onCancel }: { rows: Conflict[]; charges: Charge[]; payments: DeskPayment[]; canAct: boolean; onCancel?: (c: Charge) => void }) {
  return <ul className="pay-conflict-list">{rows.map(r => {
    const c = charges.find(x => x.id === r.chargeId);
    const guest = c?.guest ?? payments.find(p => p.reservationId === r.reservationId)?.guest ?? null;
    return <li key={`${r.kind}-${r.chargeId}`}>
      <PayBadge b={CONFLICT_BADGE[r.kind]} />
      <span><GuestLink name={guest} reservationId={r.reservationId} /> {c?.unit_name ? `· ${c.unit_name} ` : ''}· {money2(r.amount)}<br /><small>{conflictText(r)}</small></span>
      {canAct && r.kind === 'already-paid' && c?.status === 'pending' && onCancel && <button className="chip" onClick={() => onCancel(c)}>Cancel request</button>}
    </li>;
  })}</ul>;
}

/** The pending list — Guest Services → Payments and the CRM's reservation card share it. */
export function PendingTable({ rows, canAct, onDone }: { rows: Pending[]; canAct: boolean; onDone: () => void }) {
  const [remind, setRemind] = useState<Pending | null>(null);
  const [check, setCheck] = useState<Pending | null>(null);
  const [drop, setDrop] = useState<Pending | null>(null);
  const [edit, setEdit] = useState<{ p: Pending; l: PendLine; remove?: boolean } | null>(null);
  // A stay with more than one thing pending gets its total (an item asked twice counts once).
  const stayTotal = (id: string) => {
    const mine = rows.filter(r => r.reservationId === id);
    if (mine.length < 2) return null;
    const seen = new Set<string>();
    let t = 0;
    for (const r of mine) for (const l of r.lines?.length ? r.lines : [{ item: null, label: r.what, amount: r.amount ?? 0, editable: false } as PendLine]) {
      if (l.removed || l.hold) continue;
      if (l.item && l.dup) { if (seen.has(l.item)) continue; seen.add(l.item); }
      t += l.amount;
    }
    // A check-in not priced yet (not opened since 2026-12-17) is not in it: said.
    return { t: Math.round(t * 100) / 100, partial: mine.some(r => r.amount == null) };
  };
  // One stay's rows together, stays in the list's order (newest first).
  const stays = [...new Set(rows.map(r => r.reservationId))];
  const order = stays.flatMap(id => rows.filter(r => r.reservationId === id));
  return <>
    <div className="table-wrap">
      <table className="money-table">
        <thead><tr><th>Since</th><th>Guest</th><th>Unit</th><th>What <Hint>Every item on its own line. <b>Edit</b> sets what this guest pays for it,
          <b>✕</b> removes it (the guest's page stops asking), <b>Put back</b> returns it to the house rule. A pet fee, waiver, deposit or check-in extra is one
          item per stay: changing it changes every request that carries it. Only what is not paid can change — refund what is.</Hint></th>
          <th className="n">Amount</th><th>How</th><th>Reminded</th>{canAct && <th />}</tr></thead>
        <tbody>{order.map((p, i) => {
          const total = order[i - 1]?.reservationId !== p.reservationId ? stayTotal(p.reservationId) : null;
          return <Fragment key={p.key}>
          {total != null && <tr className="pend-stay"><td colSpan={4}><b>{p.guest ?? 'Guest'}</b> · {p.unit ?? '—'} · stay total</td>
            <td className="n"><b>{money2(total.t)}</b>{total.partial && <small className="note"> + a check-in not priced yet</small>}</td><td colSpan={canAct ? 3 : 2} /></tr>}
          <tr>
            <td>{day(p.since)}</td><td><GuestLink name={p.guest} reservationId={p.reservationId} /></td><td>{p.unit ?? '—'}</td>
            <td>{p.lines?.length ? <ul className="pend-lines">{p.lines.map((l, j) => (
                <li key={j} className={l.removed ? 'off' : undefined}>
                  <span>{l.label}</span>
                  <span className="n">{l.removed ? <s>{money2(l.was ?? 0)}</s> : <>{l.was != null && <s>{money2(l.was)}</s>} {money2(l.amount)}{l.hold ? ' hold' : ''}</>}</span>
                  <span className="pend-act">
                  {l.removed && <small className="note">removed</small>}
                  {l.dup && <small className="note" title={l.dup}>! asked twice</small>}
                  {canAct && l.editable && (l.removed
                    ? <button className="chip sm" onClick={() => setEdit({ p, l })}>Put back</button>
                    : <><button className="chip sm" onClick={() => setEdit({ p, l })}>Edit</button>
                       <button className="chip sm" aria-label={`Remove ${l.label}`} title="Remove this item" onClick={() => setEdit({ p, l, remove: true })}>✕</button></>)}
                  </span>
                </li>))}</ul>
              : p.what.replace(/^./, c => c.toUpperCase())}</td>
            <td className="n">{p.amount != null ? money2(p.amount) : '—'}{p.hold ? <small className="note"> + {money2(p.hold)} hold</small> : null}</td>
            <td>{p.method === 'rc' ? <RcLink url={p.rcUrl} /> : 'Card'}{p.said && <small> · ! says paid — check Airbnb</small>}</td>
            <td>{p.lastReminder ? `${day(p.lastReminder.at)} · ${who(p.lastReminder.by)}` : '—'}</td>
            {canAct && <td>{p.method === 'rc' && p.chargeId && <button className="chip" onClick={() => setCheck(p)}>{p.said ? '! Check…' : 'Check…'}</button>}
              <button className="chip" onClick={() => setRemind(p)}>Remind…</button>
              {p.claimId && <a className="chip" href={`?claim=${encodeURIComponent(p.claimId)}`} target="_blank" rel="noreferrer" title="The case this charge came from">Case ↗</a>}
              <button className="chip" onClick={() => setDrop(p)}>Cancel…</button></td>}
          </tr></Fragment>;
        })}</tbody>
      </table>
    </div>
    {remind && <RemindDialog p={remind} onClose={() => setRemind(null)} onDone={() => { setRemind(null); onDone(); }} />}
    {drop && <DropDialog p={drop} onClose={() => setDrop(null)} onDone={() => { setDrop(null); onDone(); }} />}
    {check && <RcDialog p={check} onClose={() => setCheck(null)} onDone={() => { setCheck(null); onDone(); }} />}
    {edit && <ItemDialog {...edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); onDone(); }} />}
  </>;
}

/**
 * One item of what a guest owes (owner, 2026-12-17): set its amount, remove it, or put a removed one back. The server applies it
 * everywhere the item is asked on the stay (charge-items.ts) and notes it on the case.
 */
function ItemDialog({ p, l, remove, onClose, onDone }: { p: Pending; l: PendLine; remove?: boolean; onClose: () => void; onDone: () => void }) {
  const back = !!l.removed;
  const [amount, setAmount] = useState(String(l.amount || ''));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const n = remove ? 0 : back ? null : Number(amount);
  const ok = n === null || (Number.isFinite(n) && n >= 0 && n <= 5000);
  const go = async () => {
    setBusy(true); setErr('');
    const r = await paymentAction({ action: 'adjust-item', reservationId: p.reservationId, item: l.item ?? undefined, amount: n,
      chargeId: p.chargeId ?? undefined, line: p.chargeId ? l.line : undefined, reason: reason.trim() || undefined }).catch(e => ({ ok: false, message: String(e) }));
    setBusy(false);
    if (r.ok) onDone(); else setErr(r.message ?? 'Not saved.');
  };
  const title = back ? 'Put back' : remove ? 'Remove' : 'Edit';
  return (
    <Modal title={`${title} — ${l.label}`} onClose={onClose}>
      <p className="note">{p.guest ?? 'Guest'} · {p.unit ?? '—'} · now {back ? `removed (was ${money2(l.was ?? 0)})` : money2(l.amount)}{l.was != null && !back ? ` (rule ${money2(l.was)})` : ''}</p>
      {!remove && !back && <label className="field">Amount<input type="number" min="0" max="5000" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} autoFocus /></label>}
      {!back && <label className="field">Why <small className="note">(optional — kept on the case)</small><input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. waived by the owner, agreed with the guest" /></label>}
      {p.method === 'rc' && p.chargeId && <small className="note">An Airbnb request already sent must be changed in Airbnb too.</small>}
      {back && <small className="note">Back to the house rule's amount on the guest's check-in bill.</small>}
      {err && <p className="banner error">{err}</p>}
      <div className="row-controls"><span className="rb-spacer" />
        <button className="chip" disabled={busy} onClick={onClose}>Keep it</button>
        <button className="primary" disabled={busy || !ok} onClick={go}>{busy ? 'Saving…' : back ? 'Put back' : remove || n === 0 ? `Remove ${l.label}` : `Set ${money2(n ?? 0)}`}</button></div>
    </Modal>
  );
}

const AIRBNB_RC = 'https://www.airbnb.com/resolutions';
/** "Airbnb RC" — a link to the request itself when the team pasted it (owner, 2026-11-27), else plain text. */
const RcLink = ({ url }: { url: string | null | undefined }) =>
  url ? <a href={url} target="_blank" rel="noreferrer" title="This request in Airbnb's Resolution Center">Airbnb RC ↗</a> : <>Airbnb RC</>;

/**
 * An Airbnb Resolution Center request, checked from the stay (owner, 2026-11-26): open Airbnb, then confirm or deny.
 * Confirmed → the case is paid and Kaizen sets Hostaway up (early check-in hour, late check-out, nights); denied → the guest's
 * "I already paid" is taken back and their stay page shows it pending again.
 */
function RcDialog({ p, onClose, onDone }: { p: Pending; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(String(p.amount ?? ''));
  const [url, setUrl] = useState(p.rcUrl ?? '');
  const [saved, setSaved] = useState(p.rcUrl ?? '');
  const link = saved || AIRBNB_RC;
  const saveUrl = async () => {
    setBusy(true); setErr('');
    const r = await paymentAction({ action: 'rc-link', id: p.chargeId!, url: url.trim() }).catch(e => ({ ok: false, message: String(e) }));
    setBusy(false);
    if (r.ok) { setSaved(url.trim()); p.rcUrl = url.trim() || null; } else setErr(r.message ?? 'Not saved.');
  };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async (action: 'rc-received' | 'rc-not-there') => {
    setBusy(true); setErr('');
    const r = await paymentAction({ action, id: p.chargeId!, amount: action === 'rc-received' ? Number(amount) : undefined })
      .catch(e => ({ ok: false, message: String(e) }));
    setBusy(false);
    if (r.ok) onDone(); else setErr(r.message ?? 'Not saved.');
  };
  const n = Number(amount);
  return (
    <Modal title={`Airbnb payment — ${p.guest ?? 'guest'}`} onClose={onClose}>
      <p className="note">{p.unit ?? '—'} · {p.what.replace(/^./, c => c.toUpperCase())} {p.amount != null ? money2(p.amount) : ''} · requested {day(p.since)}
        {p.said ? ' · ! the guest says it is paid' : ''}</p>
      <p><a href={link} target="_blank" rel="noreferrer">{saved ? 'Open the request in Airbnb ↗' : 'Open the Resolution Center ↗'}</a> <small className="note">— is the request paid?</small></p>
      <label className="field">Request link <small className="note">(optional — the request's page in Airbnb, so the team opens it straight away)</small>
        <span className="row-controls"><input type="url" placeholder="https://www.airbnb.com/resolutions/…" value={url} onChange={e => setUrl(e.target.value)} />
          <button className="chip" disabled={busy || url.trim() === saved} onClick={saveUrl}>{url.trim() ? 'Save link' : 'Clear'}</button></span></label>
      <label className="field">Received<input type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></label>
      <small className="note">Confirm: the case is marked paid and Kaizen sets it up in Hostaway (the hour, the nights). Not received: the guest sees it pending again.</small>
      {err && <p className="banner error">{err}</p>}
      <div className="row-controls"><span className="rb-spacer" />
        <button className="chip" disabled={busy} onClick={() => go('rc-not-there')}>✕ Not received</button>
        <button className="primary" disabled={busy || !(n > 0)} onClick={() => go('rc-received')}>{busy ? 'Saving…' : `✓ Confirm ${money2(n || 0)} received`}</button></div>
    </Modal>
  );
}

/**
 * Off the Pending list (owner, 2026-11-27: "it should be possible to cancel"). A team charge is cancelled — its pay link
 * stops working and the guest's page no longer asks for it. A check-in bill is only taken off this list, not charged; the
 * guest's own page does not change, and it comes back if the guest changes the picks.
 */
function DropDialog({ p, onClose, onDone }: { p: Pending; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const charge = !!p.chargeId;
  const go = async () => {
    setBusy(true); setErr('');
    const r = await (charge ? paymentAction({ action: 'cancel-charge', id: p.chargeId! })
      : paymentAction({ action: 'dismiss', reservationId: p.reservationId, reason: reason.trim() || undefined })).catch(e => ({ ok: false, message: String(e) }));
    setBusy(false);
    if (r.ok) onDone(); else setErr(r.message ?? 'Not saved.');
  };
  return (
    <Modal title={`${charge ? 'Cancel the charge' : 'Do not charge'} — ${p.guest ?? 'guest'}`} onClose={onClose}>
      <p className="note">{p.unit ?? '—'} · {p.what.replace(/^./, c => c.toUpperCase())}{p.amount != null ? ` ${money2(p.amount)}` : ''} · since {day(p.since)}</p>
      <p className="note">{charge
        ? `The charge is cancelled: its pay link stops working and the guest's page no longer asks for it.${p.method === 'rc' ? ' Withdraw the request in Airbnb too.' : ''}`
        : "It leaves this list and nobody chases it. The guest's own page does not change; it comes back here if the guest changes the picks."}</p>
      {!charge && <label className="field">Why <small className="note">(optional)</small><input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. paid in cash, owner's guest" /></label>}
      {err && <p className="banner error">{err}</p>}
      <div className="row-controls"><span className="rb-spacer" />
        <button className="chip" disabled={busy} onClick={onClose}>Keep it</button>
        <button className="primary" disabled={busy} onClick={go}>{busy ? 'Saving…' : charge ? 'Cancel the charge' : 'Do not charge'}</button></div>
    </Modal>
  );
}

function RemindDialog({ p, onClose, onDone }: { p: Pending; onClose: () => void; onDone: () => void }) {
  const [body, setBody] = useState(p.draft);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    const r = await paymentAction({ action: 'remind', id: p.key, reservationId: p.reservationId, body, what: p.what, amount: p.amount ?? undefined })
      .catch(e => ({ ok: false, message: String(e) }));
    setBusy(false);
    if (!r.ok) { setErr(r.message ?? 'It did not go.'); return; }
    if ('note' in r && r.note) { setNote(r.note); return; }
    onDone();
  };
  return (
    <Modal title={`Remind ${p.guest ?? 'the guest'}`} onClose={onClose}>
      <p className="note">{p.unit ?? '—'} · {p.what}{p.amount != null ? ` ${money2(p.amount)}` : ''} · {p.method === 'rc' ? 'Airbnb Resolution Center' : 'card'}
        {p.lastReminder ? ` · last reminded ${day(p.lastReminder.at)}` : ''}</p>
      {p.said && <p className="banner">! The guest says they already paid on Airbnb — check the Resolution Center before reminding.</p>}
      <label className="field">Message<textarea rows={6} value={body} onChange={e => setBody(e.target.value)} /></label>
      <small className="note">Goes through the stay's Hostaway conversation, the way it already talks (Airbnb chat, email…).</small>
      {err && <p className="banner error">{err}</p>}
      {note && <p className="banner">{note}</p>}
      <div className="row-controls"><span className="rb-spacer" />
        <button className="chip" onClick={note ? onDone : onClose}>{note ? 'Close' : 'Back'}</button>
        {!note && <button className="primary" disabled={busy || body.trim().length < 10} onClick={go}>{busy ? 'Sending…' : 'Send reminder'}</button>}</div>
    </Modal>
  );
}

export function ActionDialog({ ask, onClose, onDone }: { ask: Ask; onClose: () => void; onDone: () => void }) {
  const p = ask.kind === 'cancel-charge' ? null : ask.p;
  const target = ask.kind === 'cancel-charge' ? ask.c.id : ask.p.id;
  const max = !p ? 0 : ask.kind === 'refund' ? p.refundable : p.hold;
  const line = ask.kind !== 'cancel-charge' ? ask.line : undefined;
  const [amount, setAmount] = useState(String(line ? Math.min(line.amount, max) : max || ''));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const n = Number(amount);
  const needsAmount = ask.kind === 'refund' || ask.kind === 'keep';
  const needsReason = ask.kind === 'refund' || ask.kind === 'keep';
  const ok = (!needsAmount || (n > 0 && n <= max + 1e-9)) && (!needsReason || reason.trim().length > 2);
  const guest = ask.kind === 'cancel-charge' ? ask.c.guest : ask.p.guest;
  const title = ask.kind === 'refund' ? (line ? `Refund ${line.label}` : 'Refund') : ask.kind === 'release' ? 'Release the deposit' : ask.kind === 'keep' ? 'Keep part of the deposit' : 'Cancel the charge';
  const cta = ask.kind === 'refund' ? `Refund ${money2(n || 0)}` : ask.kind === 'release' ? `Release ${money2(p!.hold)}`
    : ask.kind === 'keep' ? `Keep ${money2(n || 0)}, release ${money2(Math.max(0, max - (n || 0)))}` : `Cancel ${money2(ask.kind === 'cancel-charge' ? ask.c.amount : 0)}`;
  const go = async () => {
    setBusy(true); setErr('');
    // An item refunded on its own: the reason starts with its name, which is how its line knows (PayLines).
    const why = reason.trim() ? (line ? `${line.label}: ${reason.trim()}` : reason.trim()) : undefined;
    const r = await paymentAction({ action: ask.kind, id: target, amount: needsAmount ? n : undefined, reason: why })
      .catch(e => ({ ok: false, message: String(e) }));
    setBusy(false);
    if (r.ok) onDone(); else setErr(r.message ?? 'It did not go through.');
  };
  return (
    <Modal title={`${title} — ${guest ?? 'guest'}`} onClose={onClose}>
      {p && <p className="note">{p.unitName ?? '—'} · {p.lines.map(l => `${l.label} ${money2(l.amount)}${l.hold ? ' (hold)' : ''}`).join(' · ')}</p>}
      {ask.kind === 'cancel-charge' && <p className="note">{ask.c.unit_name ?? '—'} · {ask.c.label} · {ask.c.method === 'rc' ? 'Airbnb RC' : 'card link'}. The pay link stops working; nothing was set up in Hostaway yet.</p>}
      {ask.kind === 'release' && <p className="note">Nothing of the deposit is charged; the hold comes off the guest's card.{p && chargesOf(p.lines) > 0 ? ` The other lines (${money2(chargesOf(p.lines))}) are charged now.` : ''}</p>}
      {ask.kind === 'keep' && <p className="note">Up to {money2(max)}. The rest goes back to the guest now; this can be done once.</p>}
      {needsAmount && <label className="field">Amount<input type="number" min="0.01" step="0.01" max={max} value={amount} onChange={e => setAmount(e.target.value)} /></label>}
      {needsAmount && max > 0 && <small className="note">Up to {money2(max)}</small>}
      <label className="field">{needsReason ? 'Why' : 'Note (optional)'}<input value={reason} onChange={e => setReason(e.target.value)}
        placeholder={ask.kind === 'keep' ? 'The damage it pays for' : ask.kind === 'refund' ? 'e.g. early check-in not possible' : ''} /></label>
      {err && <p className="banner error">{err}</p>}
      <div className="row-controls"><span className="rb-spacer" />
        <button className="chip" onClick={onClose}>Back</button>
        <button className="primary" disabled={!ok || busy} onClick={go}>{busy ? 'Working…' : cta}</button></div>
    </Modal>
  );
}
