/**
 * The crew page (§122) — one cleaner's cleans, pay, flags, extras and
 * invoice, and (once the team turns it on) what is coming.
 *
 * One view, two audiences. A cleaner opens it signed in (or by their
 * secret link) and sees only their own; the team opens Operations → Cleaners
 * and sees the same page for any cleaner, with the controls to flag a
 * clean and decide extras. Same data, same totals — what the team checks
 * is what the cleaner sees.
 *
 * Phone first: cleaners read it on a phone, so rows wrap instead of
 * scrolling sideways.
 */
import { PayoutCard } from '../components/PayoutCard.tsx';
import type { Payout } from '../lib/payouts.ts';
import { Hint } from '../components/Hint.tsx';
import { Fragment, useEffect, useRef, useState } from 'react';
import {
  crewAction, crewAdminAction, crewCleanLink, crewPhoto, crewReport, crewUpload, getCrew, getCrewAdmin, getCrewAsCleaner,
  type CleanFieldState, type CleanLink, type CrewPage, type CrewSchedule, type CrewUpcoming, type ToConfirm
} from '../api.ts';
import type { CrewClean, CrewExtra } from '../lib/crew.ts';
import { isBilled, movementText, EXTRA_MAX_AMOUNT, type Movement } from '../lib/crew.ts';
import {
  DOW_LETTER, LANGS, LANG_NAME, TX, bedsWord, dayLabel, kindWord, monthTitle, movementFor, payNote, periodLabel,
  stampLabel, voidReasonText, workText, type Lang, type Tx
} from '../lib/crew-i18n.ts';
import { money2 } from '../lib/format.ts';
import { addDays } from '../lib/dates.ts';
import { FieldReport, KINDS, type Kind, type Send } from '../components/FieldReport.tsx';
import { CleanSteps, fromWords, type Result } from '../components/CleanSteps.tsx';
import { FieldPurchaseLines } from './Inventory.tsx';
import { FlagControl, ManualCleanForm } from '../components/CleanControls.tsx';
import { PhotoPicker, shrink } from '../components/PhotoPicker.tsx';
import { ThemeToggle } from '../components/ThemeToggle.tsx';
import { AccessBox } from '../components/AccessBox.tsx';
import type { Cleaner } from '../lib/operations.ts';
import { Icon, ic } from '../components/Icon.tsx';
import { Modal } from '../components/Modal.tsx';
import { useUrlState } from '../components/useUrlState.ts';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d: string) => { const t = new Date(`${d}T12:00:00Z`); return `${DOW[t.getUTCDay()]}, ${MON[t.getUTCMonth()]} ${t.getUTCDate()}`; };
/** "2026-10-11 21:40" (New York) → "Sun, Oct 11 at 21:40". */
const stamp = (at: string) => `${day(at.slice(0, 10))} at ${at.slice(11, 16)}`;
const MOVE_ICON: Record<Movement['kind'], string> = { added: '+', moved: '⇢', time: '◷', removed: '✕' };
const Moves = ({ list, who }: { list: (Movement & { cleaner?: string })[]; who?: boolean }) => (
  <ul className="crew-moves">
    {list.map((m, i) => <li key={i} className={m.kind === 'removed' ? 'breach' : undefined}>
      {ic(MOVE_ICON[m.kind])} {who && m.cleaner ? <b>{ic(m.cleaner)}: </b> : null}{ic(movementText(m, day, !who))}</li>)}
  </ul>
);
const pay = (n: number | null) => n == null ? 'not priced' : money2(n);
type Act = (body: Record<string, unknown>) => Promise<{ ok: boolean; message?: string }>;
type Upload = (fields: Record<string, string>, files: File[]) => Promise<{ ok: boolean; message?: string }>;
const ACCEPT = 'image/*,application/pdf';

/** Evidence on an extra: links the team opens in Drive. */
export const Files = ({ files }: { files?: { id: string; name: string; url: string }[] }) => !files?.length ? null : (
  <span className="crew-files">{files.map(f => <a key={f.id} href={f.url} target="_blank" rel="noreferrer"><Icon n="clip" /> {ic(f.name)}</a>)}</span>
);

/* ── the cleaner's own page ───────────────────────────────────────── */

/**
 * What a cleaner sees, signed in or through their link — or, with
 * `asCleaner`, the team previewing it: the same page from the same server
 * code, with the cleaner's buttons sending nothing.
 */
/** §139: the cleaner's page with example data, every button kept in the browser (Practice.tsx). */
export interface PracticeCrew {
  get: () => Promise<CrewPage>; act: Act; upload: Upload; report: Send; shareLink: ShareLink; photo: (id: string) => Promise<string>;
}

export function CrewHome({ token, asCleaner, practice }: { token?: string | null; asCleaner?: string; practice?: PracticeCrew }) {
  const [page, setPage] = useState<CrewPage | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [err, setErr] = useState('');
  // §129: the cleaner's language — theirs from the server; a switch here is saved for every device.
  const [lang, setLang] = useState<Lang | null>(null);
  const shown: Lang = lang ?? page?.cleaner.lang ?? 'en';
  const load = () => (practice ? practice.get().then(p => ({ ok: true as const, ...p }))
                     : asCleaner ? getCrewAsCleaner(asCleaner, period) : getCrew(period, token))
    .then(r => { if (r.ok) { setPage(r); setErr(''); } else setErr(r.message ?? TX[shown].loadFail); })
    .catch(e => setErr(String(e)));
  useEffect(() => { void load(); }, [period]);
  const act: Act = practice ? practice.act : asCleaner ? inert : body => crewAction(body, token);
  const choose = (l: Lang) => { setLang(l); void act({ action: 'setLang', lang: l }).catch(() => {}); };

  if (err) return <p className="banner error">{ic(err)}</p>;
  if (!page) return <p className="note loading-dot">{ic(TX[shown].loading)}</p>;
  return <CrewView page={page} mode="cleaner" lang={shown} onLang={choose} onPeriod={setPeriod} reload={load}
                   act={act} upload={practice ? practice.upload : asCleaner ? inert : (f, files) => crewUpload(f, files, token)}
                   report={practice ? practice.report : asCleaner ? inert : (f, files) => crewReport(f, files, token)}
                   shareLink={practice ? practice.shareLink : asCleaner ? inert : key => crewCleanLink(key, token)}
                   photo={practice ? practice.photo : id => crewPhoto(id, asCleaner ? { asCleaner } : { token })} />;
}

/* ── the team's side, in Operations ───────────────────────────────── */

/** Operations → Cleaners: any cleaner's page as they see it (their extras and purchases wait in Operations → Approvals). */
export function CrewAdmin({ roster, canEdit, canPay = false, onRoster }: { roster: Cleaner[]; canEdit: boolean; canPay?: boolean; onRoster?: () => void }) {
  const fromHash = decodeURIComponent(/^#crew\/(.+)$/.exec(location.hash)?.[1] ?? '');
  const [name, setName] = useState(roster.some(c => c.name === fromHash) ? fromHash : '');
  const [period, setPeriod] = useState<string | null>(null);
  // Owner, 2026-10-24: any dates, not only the invoice periods — `to` set = the team's own span.
  const [to, setTo] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newCleaner, setNewCleaner] = useState<{ name: string; email: string; lang: 'en' | 'es' } | null>(null);
  const [page, setPage] = useState<CrewPage | null>(null);
  const [schedule, setSchedule] = useState<CrewSchedule | null>(null);
  const [toConfirm, setToConfirm] = useState<ToConfirm[]>([]);
  const [payout, setPayout] = useState<Payout | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  // Owner, 2026-10-25: the schedule takes seconds (three Hostaway calls). A new cleaner or period asks twice at once:
  // a fast answer without the schedule paints the page, the full one replaces it. A reload after an edit asks only
  // the full one — what is on screen stays, under the bar, until it comes.
  const load = (fast = false) => {
    const n = ++seq.current;
    let full = false;
    setLoading(true);
    const apply = (r: Awaited<ReturnType<typeof getCrewAdmin>>, isFull: boolean) => {
      if (n !== seq.current || (!isFull && full)) return;
      if (isFull) full = true;
      if (!r.ok) { if (isFull) setErr(r.message ?? 'Could not load.'); return; }
      setPage(r.page); setToConfirm(r.toConfirm ?? []); setPayout(r.payout ?? null); setErr('');
      if (r.schedule) setSchedule(r.schedule);
    };
    if (fast) void getCrewAdmin(name || null, period, to, true).then(r => apply(r, false)).catch(() => {});
    return getCrewAdmin(name || null, period, to)
      .then(r => apply(r, true))
      .catch(e => { if (n === seq.current) setErr(String(e)); })
      .finally(() => { if (n === seq.current) setLoading(false); });
  };
  useEffect(() => { void load(true); }, [name, period, to]);
  const pick = (from: string | null, until: string | null = null) => { setPeriod(from); setTo(until); };
  // Picking a cleaner leaves the address alone (owner, 2026-10-17); "View as cleaner ↗" is the separate tab.

  return (
    <>
      {err && <p className="banner error">{ic(err)}</p>}
      {loading && <div className="load-note" role="status"><div className="load-bar" />Loading…</div>}
      <div className="row-controls">
        <label>See a cleaner's page as they see it
          <select value={name} onChange={e => { setName(e.target.value); pick(null); setAdding(false); }}>
            <option value="">Choose…</option>
            {roster.map(c => <option key={c.name} value={c.name}>{c.name}{c.active ? '' : ' (inactive)'}{c.email ? '' : ' — no sign-in address'}</option>)}
          </select></label>
        {/* A separate tab with only the cleaner's page — nothing of the team's around it. */}
        {name && <a className="chip" href={`/#as-cleaner/${encodeURIComponent(name)}`} target="_blank" rel="noreferrer"><Icon n="eye" /> View as cleaner ↗</a>}
        {/* Owner, 2026-10-17: each cleaner's invoice period, on their page — the invoice below follows at once. */}
        {page && page.cleaner.name === name && (
          <label>Invoice
            <select value={page.cleaner.invoicePeriod} disabled={!canEdit}
                    onChange={e => void crewAdminAction({ action: 'invoicePeriod', name, period: e.target.value })
                      .then(r => { if (r.ok) { if (period === null && to === null) void load(); else pick(null); } else setErr(r.message ?? 'Could not save.'); })
                      .catch(x => setErr(String(x)))}>
              <option value="weekly">weekly (Sun–Sat, paid Sunday)</option>
              <option value="monthly">monthly (paid early the next month)</option>
            </select></label>
        )}
        {page && page.cleaner.name === name && canEdit && !adding &&
          <button className="chip" onClick={() => setAdding(true)}>+ Add a clean</button>}
        {canEdit && !newCleaner && <button className="chip" onClick={() => setNewCleaner({ name: '', email: '', lang: 'en' })}>+ Add cleaner</button>}
        {name && canEdit && <button className="link tiny danger" onClick={() => {
          if (!confirm(`Remove ${name} from the roster? Their page, sign-in and link stop working and the rule stops picking them. ` +
                       'Their past cleans and pay stay as they are. To pause them instead, untick Active in Setup → Cleaners & pay.')) return;
          void crewAdminAction({ action: 'removeCleaner', name })
            .then(r => { if (r.ok) { setName(''); pick(null); onRoster?.(); } else setErr(r.message ?? 'Could not remove.'); })
            .catch(x => setErr(String(x)));
        }}>Remove {name}</button>}
      </div>
      {newCleaner && (
        <div className="card">
          <h2>New cleaner <Hint>They start at mid tier, standard level, with no rates — their cleans read "not priced" until you set rates in
            Setup → Cleaners & pay. The address is the Google account they sign in with (also add it to the Cloudflare Access policy); it can wait.</Hint></h2>
          <div className="row-controls">
            <label>Name<input value={newCleaner.name} autoFocus onChange={e => setNewCleaner(c => c && { ...c, name: e.target.value })} /></label>
            <label>Sign-in address (optional)<input type="email" value={newCleaner.email} onChange={e => setNewCleaner(c => c && { ...c, email: e.target.value })} /></label>
            <label>Page language
              <select value={newCleaner.lang} onChange={e => setNewCleaner(c => c && { ...c, lang: e.target.value as 'en' | 'es' })}>
                <option value="en">English</option><option value="es">Spanish</option>
              </select></label>
          </div>
          <div className="button-row">
            <button className="secondary" onClick={() => setNewCleaner(null)}>Cancel</button>
            <button disabled={!newCleaner.name.trim()} onClick={() => void crewAdminAction({ action: 'addCleaner', ...newCleaner })
              .then(r => { if (r.ok) { const n = newCleaner.name.trim(); setNewCleaner(null); onRoster?.(); setName(n); pick(null); } else setErr(r.message ?? 'Could not add.'); })
              .catch(x => setErr(String(x)))}>Add</button>
          </div>
        </div>
      )}
      {adding && page && (
        <ManualCleanForm today={page.today} roster={roster} initial={{ cleaner: name, kind: 'extra' }}
                         onCancel={() => setAdding(false)} onDone={() => { setAdding(false); void load(); }} />
      )}
      {page && <CrewView page={page} mode="team" canEdit={canEdit} onPeriod={p => pick(p)} onRange={pick} reload={load} act={crewAdminAction} />}
      {/* Owner, 2026-10-25: the invoice paid — Stripe or by hand. Not for the team's own dates: pay goes by invoice period. */}
      {page && page.cleaner.name === name && !page.period.custom && (
        <PayoutCard kind="cleaner" payee={name} today={page.today} canPay={canPay} onChanged={load} payout={payout}
                    invoice={{ number: page.invoice.number, period: page.invoice.period, open: page.invoice.open, total: page.invoice.total,
                               unpriced: page.invoice.unpriced, pending: page.invoice.pendingExtras }} />
      )}
      {toConfirm.length > 0 && (
        <div className="card">
          <h2>Cancelled after arrival — confirm <span className="chan-tag">{toConfirm.length}</span> <Hint>These bookings were cancelled on or after their arrival day, so the guest may have used the unit.
            Each clean waits here — unpaid, unassigned — until someone says who cleaned it, or that no clean was needed.</Hint></h2>
          <div className="crew-list">
            {toConfirm.map(t => <ConfirmRow key={t.key} t={t} roster={roster} canEdit={canEdit} onDone={load} />)}
          </div>
        </div>
      )}
      {!schedule && loading && (
        <div className="card"><h2>What cleaners see ahead</h2>
          <div className="load-note" role="status"><div className="load-bar" />Reading the schedule from Hostaway…</div></div>
      )}
      {schedule && (
        <div className="card">
          <h2>What cleaners see ahead <Hint>{ic(schedule.enabled ? 'The whole schedule is published: cleaners see everything ahead.'
              : `What a person assigned, and the rule's picks ${schedule.autoDays} days ahead — marked 👁 on the board. Nothing to confirm.`)} Change it in Setup → Crew pages.</Hint></h2>
          <p className="note">
            {schedule.confirmed
              ? <>Last daily update {ic(stamp(schedule.confirmed.at))}{ic(schedule.confirmed.by === 'daily update' ? '' : ` (by ${schedule.confirmed.by})`)}.</>
              : 'The first daily update comes with the next daily pass.'}
          </p>
          {schedule.problem && <p className="banner warn">▲ {ic(schedule.problem)}</p>}
          {schedule.confirmed && schedule.movements.length > 0 && (
            <><b>Changes since that update — what cleaners are told ({schedule.movements.length})</b><Moves list={schedule.movements} who /></>
          )}
        </div>
      )}
    </>
  );
}

/** The cleaner's buttons, shown to the team but sending nothing. */
const inert = async () => ({ ok: false, message: 'Preview — only the cleaner can do this, from their own page. Nothing was sent.' });

/** One held clean: who cleaned it and when — or no clean. */
function ConfirmRow({ t, roster, canEdit, onDone }: { t: ToConfirm; roster: Cleaner[]; canEdit: boolean; onDone: () => void }) {
  const [cleaner, setCleaner] = useState('');
  const [date, setDate] = useState(t.date);
  const [deep, setDeep] = useState(t.deep);
  const [msg, setMsg] = useState('');
  const go = async (who: string | null) => {
    const r = await crewAdminAction({ action: 'confirmClean', key: t.key, cleaner: who, date, deep })
      .catch(e => ({ ok: false as const, message: String(e) }));
    if (!r.ok) { setMsg(r.message ?? 'Not saved.'); return; }
    onDone();
  };
  return (
    <div className="crew-row">
      <div><b>{ic(t.unit)}</b>{ic(t.beds ? ` · ${t.beds}BR` : '')}<div className="sub-n">{ic(t.guest ?? '')}</div></div>
      <div className="breach">▲ {ic(t.note)}</div>
      <div />
      {canEdit && (
        <div className="crew-decide">
          <select value={cleaner} onChange={e => setCleaner(e.target.value)}>
            <option value="">Who cleaned it?</option>
            {roster.filter(c => c.active).map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          <input type="date" value={date} onChange={e => setDate(e.target.value)} />
          <label className="check inline"><input type="checkbox" checked={deep} onChange={e => setDeep(e.target.checked)} /> deep</label>
          <button className="small" disabled={!cleaner} onClick={() => void go(cleaner)}>✓ Cleaned</button>
          <button className="small secondary" onClick={() => void go(null)}>No clean needed</button>
        </div>
      )}
      {msg && <div className="breach">{ic(msg)}</div>}
    </div>
  );
}

/**
 * The clean an approval belongs to (owner, 2026-12-13: "in the approvals the clean is not seen"), in a pop-up:
 * the same row the cleaner's page shows the team — done or not, the photos before and after (open), its extras —
 * read from that one day of the cleaner's page, photos of any age included.
 */
export function CleanPeek({ cleaner, cleanKey, date, canEdit, onClose, onChanged }: {
  cleaner: string; cleanKey: string; date: string; canEdit: boolean; onClose: () => void; onChanged: () => void;
}) {
  const [page, setPage] = useState<CrewPage | null>(null);
  const [err, setErr] = useState('');
  const load = () => getCrewAdmin(cleaner, date, date, true)
    .then(r => { if (r.ok && r.page) setPage(r.page); else setErr(r.ok ? `No page for ${cleaner}.` : r.message ?? 'Could not load.'); })
    .catch(e => setErr(String(e)));
  useEffect(() => { void load(); }, [cleaner, cleanKey, date]);
  const c = page?.cleans.find(x => x.key === cleanKey);
  return (
    <Modal title={`${cleaner}'s clean`} onClose={onClose}>
      {err && <p className="banner error">{ic(err)}</p>}
      {!page && !err && <div className="load-note" role="status"><div className="load-bar" />Loading…</div>}
      {page && !c && <p className="note">This clean is no longer on {cleaner}'s page (moved to someone else, or taken off).</p>}
      {page && c && <div className="crew-list">
        <CleanRow c={c} extras={page.extras.filter(e => e.key === c.key)} today={page.today} extraFrom={page.extraFrom}
                  fs={page.field?.[c.key]} photos={page.fieldPhotos?.[c.key]} photosOpen
                  getPhoto={id => crewPhoto(id, { asCleaner: page.cleaner.name })}
                  mode="team" canEdit={canEdit} act={crewAdminAction} reload={() => { void load(); onChanged(); }} lang="en" />
        {!page.fieldPhotos?.[c.key]?.length && <p className="note">No photos sent for this clean.</p>}
      </div>}
    </Modal>
  );
}

/** `record`: a cleaner's purchase — approved only by recording it in the inventory (§150). */
export function Decide({ id, onDone, kind = 'decideExtra', record }: {
  id: string; onDone: () => void; kind?: 'decideExtra' | 'decideField'; record?: { unitId: string | null; said: string; amount: number; hasReceipt: boolean };
}) {
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [recording, setRecording] = useState(false);
  const [denying, setDenying] = useState(false);
  const go = async (status: 'approved' | 'denied', lines?: unknown[], aliases?: unknown[]) => {
    const r = await crewAdminAction({ action: kind, id, status, note, ...(lines ? { lines } : {}), ...(aliases?.length ? { aliases } : {}) }).catch(e => ({ ok: false as const, message: String(e) }));
    if (!r.ok) { setMsg(r.message ?? 'Not saved.'); return; }
    onDone();
  };
  if (recording && record) return <>
    <FieldPurchaseLines id={id} {...record} onSave={(lines, aliases) => go('approved', lines, aliases)} onCancel={() => setRecording(false)} />
    {msg && <span className="breach">{ic(msg)}</span>}
  </>;
  // Owner, 2026-10-28: minimal — two small buttons; the note the person reads is asked only when denying.
  return (
    <span className="charge-decide">
      {!denying ? <>
        {record ? <button className="mini" title="Approve it by recording what was bought, and where it went, in the inventory"
                          onClick={() => { setMsg(''); setRecording(true); }}><Icon n="done" /> Approve…</button>
                : <button className="mini" title="Approve — it is paid and reaches Costs" onClick={() => void go('approved')}><Icon n="done" /> Approve</button>}
        <button className="mini secondary" title="Deny — you write why; they read it" onClick={() => setDenying(true)}>Deny…</button>
      </> : <>
        <input value={note} maxLength={500} autoFocus placeholder="Why — they read it" onChange={e => setNote(e.target.value)} />
        <button className="mini secondary" disabled={!note.trim()} onClick={() => void go('denied')}>Deny</button>
        <button className="link tiny" onClick={() => { setDenying(false); setNote(''); }}>Cancel</button>
      </>}
      {msg && <span className="breach">{ic(msg)}</span>}
    </span>
  );
}

/* ── the page itself ──────────────────────────────────────────────── */

/** The team's shortcuts besides the invoice periods: the last N days, to today. */
const RANGE_PRESETS: [string, number][] = [['Last 7 days', 6], ['Last 30 days', 29]];
/** Same cap as the server's (functions/_lib/crew.ts). */
const CUSTOM_MAX_DAYS = 92, CUSTOM_AHEAD = 30;

function CrewView({ page, mode, canEdit = false, onPeriod, onRange, reload, act, upload, report, shareLink, photo, lang = 'en', onLang }: {
  page: CrewPage; mode: 'cleaner' | 'team'; canEdit?: boolean;
  onPeriod: (from: string) => void; reload: () => void;
  /** The team's own dates (Operations → Cleaners); the cleaner's page has only their invoice periods. */
  onRange?: (from: string, to: string) => void;
  act: Act; upload?: Upload;
  /** §134: supplies and problems, and the link for the people they hire — the cleaner's page only. */
  report?: Send; shareLink?: ShareLink; photo?: (id: string) => Promise<string>;
  /** The cleaner's language (§129); the team's view is English. */
  lang?: Lang; onLang?: (l: Lang) => void;
}) {
  const { invoice: inv, period } = page;
  const tx = TX[lang];
  const kind = page.cleaner.invoicePeriod;
  const shown = page.cleans.filter(c => c.date >= period.from && c.date <= period.to);
  const extrasOf = (key: string) => page.extras.filter(e => e.key === key);
  const flagged = shown.filter(c => c.flagNote).length;
  const excluded = shown.filter(c => c.voidReason).length;
  const team = mode === 'team';
  // §134: Options on each clean of the cleaner's own (today and ahead in Coming up; the last days in Cleans).
  const ctx: FieldCtx | undefined = report && shareLink && photo && page.supplies && mode === 'cleaner'
    ? { report, shareLink, photo, supplies: page.supplies, today: page.today, extraFrom: page.extraFrom, reload } : undefined;
  const aheadKeys = new Set(page.upcoming.rows.map(r => r.key));
  const [sec, setSec] = useState<'up' | 'today' | 'past' | 'future' | 'pay' | 'help'>('up');
  // The phone's back gesture steps back through the sections instead of leaving the page (useUrlState.ts).
  useUrlState('sec', sec, setSec, { def: 'up', valid: v => ['up', 'today', 'past', 'future', 'pay', 'help'].includes(v) });

  const cleansList = (noExtraFor: Set<string>, fieldCtx?: FieldCtx) => (
    <div className="card no-print">
      <h2>{ic(tx.cleansTitle(periodLabel(lang, period, kind)))}
        {team && canEdit && <> <Hint label="Editing cleans">⚑ Flag: a note the cleaner reads — on a clean already done, with a deduction or a corrected pay.
          ✎ Correct: deep or regular, and the price. ○ Not paid: takes a clean before today off the pay (and Costs), with the reason the cleaner reads; only those can be put back here.
          Today and ahead belong to the board (Movements). + Add a clean: a manual clean for this cleaner, any day.</Hint></>}</h2>
      <p className="note">
        {ic(tx.paidCount(inv.lines.length))} · {ic(money2(inv.total))}{ic(inv.open ? tx.soFar : '')}
        {excluded > 0 && <> · {ic(tx.notPaidCount(excluded))}</>}
        {flagged > 0 && <> · <span className="breach">{ic(tx.flaggedCount(flagged))}</span></>}
        {inv.pendingExtras > 0 && <> · {ic(tx.extrasWaiting(inv.pendingExtras))}</>}
      </p>
      {!shown.length ? <p className="note">{ic(tx.noCleans)}</p> : (
        <div className="crew-list">
          {shown.map(c => (
            <CleanRow key={c.key} c={c} extras={extrasOf(c.key)} today={page.today} extraFrom={page.extraFrom}
                      fs={aheadKeys.has(c.key) ? undefined : page.field?.[c.key]} noExtra={noExtraFor.has(c.key)}
                      quick={fieldCtx ? quickFor(page, c.key, fieldCtx) : undefined}
                      photos={team ? page.fieldPhotos?.[c.key] : undefined}
                      getPhoto={id => crewPhoto(id, { asCleaner: page.cleaner.name })}
                      mode={mode} canEdit={canEdit} act={act} upload={upload} reload={reload} lang={lang} />
          ))}
        </div>
      )}
    </div>
  );
  const invoicePick = (
    <label>{ic(tx.periodField(kind))}
      <select value={period.custom ? '' : period.from} onChange={e => { if (e.target.value) onPeriod(e.target.value); }}>
        {period.custom && <option value="">{ic(periodLabel(lang, period, kind))} (dates picked)</option>}
        {page.periods.map(p => <option key={p.from} value={p.from}>{periodLabel(lang, p, kind)}</option>)}
      </select></label>
  );
  // Owner, 2026-10-24: the invoice periods stay as the presets; the team can review any other span.
  const periodPick = !onRange ? invoicePick : (
    <div className="row-controls">
      {invoicePick}
      {RANGE_PRESETS.map(([label, days]) => {
        const from = addDays(page.today, -days);
        return <button key={label} className={period.custom && period.from === from && period.to === page.today ? 'chip active' : 'chip'}
                       onClick={() => onRange(from, page.today)}>{label}</button>;
      })}
      <input type="date" className="date-in" title="From" value={period.from} max={period.to}
             onChange={e => { const v = e.target.value; if (v) onRange(v, v > period.to ? v : addDays(v, CUSTOM_MAX_DAYS) < period.to ? addDays(v, CUSTOM_MAX_DAYS) : period.to); }} />
      <span className="note">to</span>
      <input type="date" className="date-in" title={`To — up to ${CUSTOM_MAX_DAYS} days after the first`} value={period.to} min={period.from} max={addDays(page.today, CUSTOM_AHEAD)}
             onChange={e => { const v = e.target.value && (e.target.value > addDays(page.today, CUSTOM_AHEAD) ? addDays(page.today, CUSTOM_AHEAD) : e.target.value);
               if (v) onRange(v < period.from ? v : addDays(v, -CUSTOM_MAX_DAYS) > period.from ? addDays(v, -CUSTOM_MAX_DAYS) : period.from, v); }} />
      <Hint label="Dates">The invoice periods are the presets; any other dates show the cleans in them (up to {CUSTOM_MAX_DAYS} days). Pay does not move:
        each clean is still paid with the invoice period it falls in.</Hint>
    </div>
  );
  const help = page.help?.filter(h => (h.lang ?? 'en') === lang) ?? [];

  // §134, the owner: no wasted space on top — one line (hello, language, help, day/night) and the
  // sections right under it: Today (a button per clean), Past (open to edit, close each), Future (share
  // or turn down) and Pay (the list and invoice, each recent row with the same small buttons).
  if (mode === 'cleaner' && ctx) {
    const active = activeCleans(page);
    const todays = active.filter(a => a.date === page.today);
    const past = active.filter(a => a.date < page.today);
    const future = page.upcoming.rows.filter(r => r.date > page.today);
    const activeKeys = new Set(active.map(a => a.key));
    const sec2 = sec === 'up' ? (todays.length ? 'today' : future.length ? 'future' : 'today') : sec;
    const secs: [typeof sec2, string][] = [['today', tx.secToday(todays.length)], ['past', tx.secPast(past.length)],
      ['future', tx.secFuture(future.length)], ['pay', tx.secPay]];
    return (
      <div className="crew">
        <div className="crew-top no-print">
          <b className="crew-top-name">{ic(tx.hi(page.cleaner.name))}{!page.cleaner.active && <span className="chan-tag">{ic(tx.inactive)}</span>}</b>
          <span className="mini-tools">
            {onLang && <span className="todo-kind" role="group" aria-label="Language / Idioma">
              {LANGS.map(l => <button key={l} className={l === lang ? 'chip active' : 'chip'} aria-label={LANG_NAME[l]} onClick={() => onLang(l)}>{ic(l.toUpperCase())}</button>)}
            </span>}
            {!!help.length && <button className={sec2 === 'help' ? 'chip active' : 'chip'} aria-label={tx.secHelp} onClick={() => setSec(sec2 === 'help' ? 'up' : 'help')}><Icon n="help" /></button>}
            <ThemeToggle />
          </span>
        </div>
        <div className="crew-secs no-print" role="tablist">
          {secs.map(([k, l]) => <button key={k} role="tab" aria-selected={sec2 === k} className={sec2 === k ? 'on' : ''} onClick={() => setSec(k)}>{ic(l)}</button>)}
        </div>

        {sec2 === 'today' && <TodayCleans list={todays} page={page} lang={lang} ctx={ctx} act={act} reload={reload} />}
        {sec2 === 'past' && <PastCleans list={past} page={page} lang={lang} ctx={ctx} act={act} reload={reload} />}
        {sec2 === 'future' && <>
          <Upcoming page={page} act={act} reload={reload} lang={lang} ctx={ctx} afterToday />
          <CrewCalendar page={page} lang={lang} />
        </>}
        {sec2 === 'pay' && <>
          <div className="card no-print">{periodPick}</div>
          {cleansList(activeKeys, ctx)}
          <InvoiceView page={page} lang={lang} />
        </>}
        {sec2 === 'help' && (
          <div className="card no-print">
            {help.map(h => (
              <details key={h.title} open={help.length === 1}>
                <summary><b><Icon n="help" /> {ic(h.title)}</b></summary>
                {h.purpose && <p className="note">{ic(h.purpose)}</p>}
                <ol>{h.steps.map((st, i) => <li key={i}>{ic(st.text)}{st.detail && <div className="note crew-help">{ic(st.detail)}</div>}</li>)}</ol>
                {h.body && <div className="note crew-help">{ic(h.body)}</div>}
              </details>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="crew">
      <div className="card no-print">
        <h2>{ic(team ? page.cleaner.name : tx.hi(page.cleaner.name))}
          {team && page.cleaner.level && <span className="chan-tag" title="Only the team sees this">{ic(page.cleaner.level)} level</span>}
          {!page.cleaner.active && <span className="chan-tag">{ic(tx.inactive)}</span>}</h2>
        {onLang && (
          <div className="todo-kind" role="group" aria-label="Language / Idioma">
            {LANGS.map(l => <button key={l} className={l === lang ? 'chip active' : 'chip'} onClick={() => onLang(l)}>{ic(LANG_NAME[l])}</button>)}
          </div>
        )}
        {periodPick}
      </div>

      {mode === 'cleaner' && !!page.help?.filter(h => (h.lang ?? 'en') === lang).length && (
        <div className="card no-print">
          {page.help.filter(h => (h.lang ?? 'en') === lang).map(h => (
            <details key={h.title}>
              <summary><b><Icon n="help" /> {ic(h.title)}</b></summary>
              {h.purpose && <p className="note">{ic(h.purpose)}</p>}
              <ol>{h.steps.map((st, i) => <li key={i}>{ic(st.text)}{st.detail && <div className="note crew-help">{ic(st.detail)}</div>}</li>)}</ol>
              {h.body && <div className="note crew-help">{ic(h.body)}</div>}
            </details>
          ))}
        </div>
      )}
      <Upcoming page={page} act={mode === 'cleaner' ? act : undefined} reload={reload} lang={lang} ctx={ctx} />
      {/* §134: right under what is coming — reporting supplies is what they do after each clean. */}
      <CrewCalendar page={page} lang={lang} />

      {cleansList(new Set())}

      <InvoiceView page={page} lang={lang} />
    </div>
  );
}

/* ── reports and the helper's link, per clean (§134) ─────────────── */

type ShareLink = (key: string) => Promise<{ ok: boolean; message?: string } & Partial<CleanLink>>;
/** What a clean row needs to offer its Options — absent on the team's view. */
interface FieldCtx { report: Send; shareLink: ShareLink; supplies: NonNullable<CrewPage['supplies']>; today: string; extraFrom: string; reload: () => void;
  /** A photo of one of their cleans, as an object URL. */ photo: (id: string) => Promise<string> }

/** A clean the cleaner works today or did in the last days (§134). */
interface ActiveClean {
  key: string; date: string; unit: string; beds: number | null; deep: boolean; time: string | null; manual: string | null;
  sameDay: boolean; checkIn: string | null; price: number | null; tasks?: string[];
  /** Still in "Coming up" (today's): it can still be turned down. */
  ahead: boolean;
  /** When the cleaner confirmed it — today's clean, from Coming up. */
  accepted?: string | null;
}

/** §142: the check-in a cleaner must finish before — 4:00 PM by default, the
 *  real time when the guest comes earlier (early check-in). A late check-out is
 *  already shown as the checkout (start) time. The label on a checkout clean. */
const DEFAULT_CHECKIN = '4:00 PM';
function clockMins(t: string | null): number | null {
  const m = t && /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(t.trim());
  return m ? (Number(m[1]) % 12 + (/pm/i.test(m[3]!) ? 12 : 0)) * 60 + Number(m[2]) : null;
}
function checkInFlag(tx: (typeof TX)[Lang], c: { sameDay: boolean; checkIn: string | null }) {
  const mins = clockMins(c.checkIn);
  const time = mins != null && mins < 16 * 60 ? c.checkIn! : DEFAULT_CHECKIN; // earlier than 4 PM = early check-in
  return <span className="ops-flag urgent">{ic(c.sameDay ? tx.checkInConfirmed(time) : tx.checkInBy(time))}</span>;
}

/** Today's cleans (from Coming up, else the record), then the last 3 days' — newest first. */
function activeCleans(page: CrewPage): ActiveClean[] {
  const from = addDays(page.today, -3);
  const out = new Map<string, ActiveClean>();
  for (const r of page.upcoming.rows) if (r.date === page.today) out.set(r.key, {
    key: r.key, date: r.date, unit: r.unit, beds: r.beds, deep: r.deep, time: r.time, manual: r.manual,
    sameDay: r.sameDay, checkIn: r.checkIn, price: r.price, tasks: r.tasks, ahead: true, accepted: r.accepted });
  for (const c of page.cleans) if (!out.has(c.key) && c.date <= page.today && c.date >= from && isBilled(c, page.today)) out.set(c.key, {
    key: c.key, date: c.date, unit: c.unit, beds: c.beds, deep: c.deep, time: null, manual: c.kind !== 'checkout' ? c.kind : null,
    sameDay: false, checkIn: null, price: c.price, ahead: false });
  return [...out.values()].sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * One of the cleaner's own cleans, worked like a helper works it (the owner:
 * the same for everyone but the extra) — "My clean" (the 4 steps), "Report or
 * ask", and "Extra", the cleaner's alone; the helper's link one tap below.
 * Every option is a tab on top — the owner: the cleaner sees them all and
 * switches with a tap; "Can't do it" sits with the clean's time.
 */
function CleanCard({ a, page, lang, ctx, act, reload, initialTab = 'clean', onClose, head = true }: {
  a: ActiveClean; page: CrewPage; lang: Lang; ctx: FieldCtx; act?: Act; reload: () => void;
  initialTab?: 'clean' | 'report' | 'extra' | 'share'; onClose?: () => void;
  /** False inside a row that already says which clean it is. */ head?: boolean;
}) {
  const tx = TX[lang];
  const [tab, setTab] = useState<'clean' | 'report' | 'extra' | 'share'>(initialTab);
  const [declining, setDeclining] = useState(false);
  const [fs, setFs] = useState<CleanFieldState | undefined>(page.field?.[a.key]);
  const unitId = ctx.supplies.units.find(u => u.name === a.unit)?.id ?? '';
  // An extra only on a clean done (today or before) and recent enough — the server checks the same.
  const extraOk = a.date <= ctx.today && a.date >= ctx.extraFrom;
  const extras = page.extras.filter(e => e.key === a.key && e.status !== 'cancelled');
  const tabs: ['clean' | 'report' | 'extra' | 'share', string][] = [['clean', tx.tabClean], ['report', tx.tabReport],
    ...(extraOk ? [['extra', tx.tabExtra] as ['extra', string]] : []), ['share', tx.tabShare]];
  return (
    <div className={head ? 'clean-card' : 'clean-card bare'}>
      {head && <>
        <div className="clean-card-top">
          <p className="clean-card-title"><b>{ic(dayLabel(lang, a.date))}</b></p>
          {a.ahead && act && !declining && <span className="claim-btns"><ConfirmButton tx={tx} cleanKey={a.key} accepted={a.accepted} act={act} reload={reload} />
            <DeclineButton tx={tx} onClick={() => setDeclining(true)} /></span>}
        </div>
        {declining && act && <DeclineForm cleanKey={a.key} act={act} reload={reload} lang={lang} onCancel={() => setDeclining(false)} />}
        <p className="clean-card-unit"><Icon n="home" /> {ic(a.unit)}{a.beds ? <span className="sub-n"> · {ic(bedsWord(lang, a.beds))}</span> : null}
          {a.price != null && <span className="sub-n"> · {ic(money2(a.price))}</span>}</p>
        <p className="note">{ic(a.manual ? tx.manualClean(kindWord(lang, a.manual)) : a.time ? tx.checkout(a.time) : '')}
          {!a.manual && a.date >= ctx.today && checkInFlag(tx, a)}
          {a.deep && <span className="ops-flag deep">{ic(tx.deep)}</span>}</p>
        {page.access?.[a.key] && <AccessBox tx={tx} a={page.access[a.key]!} />}
        {!!a.tasks?.length && <div className="breach">{ic(tx.fromInspection)}<ul className="crew-moves">{a.tasks.map((t, i) => <li key={i}>{ic(t)}</li>)}</ul></div>}
        <FieldLine fs={fs} lang={lang} />
        {extras.map(e => <p key={e.id} className={e.status === 'denied' ? 'breach' : 'sub-n'}><Icon n="cash" /> +{ic(money2(e.amount))} — {ic(e.description)} · {ic(tx.extraWord[e.status])}</p>)}
      </>}
      <>
        <div className={`report-tabs ${['', '', 'two', 'three', 'four'][tabs.length]}`} role="tablist">
          {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{ic(l)}</button>)}
        </div>
        {tab === 'clean' && <CleanSteps tx={tx} items={ctx.supplies.items} state={fs} onState={setFs}
          place={page.access?.[a.key]?.supplies ?? page.places?.[a.key] ?? null}
          sendPhoto={(stage, f) => ctx.report({ action: 'cleanPhoto', key: a.key, stage }, [f]) as Promise<Result>}
          taken={(lines, out) => ctx.report(lines ? { action: 'cleanTaken', key: a.key, lines: JSON.stringify(lines), out: JSON.stringify(out) }
                                           : { action: 'cleanNothing', key: a.key, out: JSON.stringify(out) }, []) as Promise<Result>}
          mark={kind => ctx.report({ action: 'cleanMark', key: a.key, kind }, []) as Promise<Result>} />}
        {tab === 'report' && <FieldReport tx={tx} items={ctx.supplies.items}
          send={(f, files) => ctx.report({ ...f, cleaningKey: a.key, unitId }, files)} />}
        {tab === 'extra' && <ExtraPanel tx={tx} send={(f, files) => ctx.report({ action: 'addExtra', key: a.key, ...f }, files)}
          onClose={sent => { setTab('clean'); if (sent) reload(); }} />}
        {tab === 'share' && <SharePanel cleanKey={a.key} lang={lang} get={ctx.shareLink} onClose={() => setTab('clean')} />}
        {onClose && <div className="clean-card-foot"><button className="fr-btn secondary" onClick={onClose}>{ic(tx.supClose)}</button></div>}
      </>
    </div>
  );
}

/**
 * Today: one big button per clean when there are several — a row that stays
 * on top while scrolling (the owner: switch without scrolling back up), and
 * slides sideways when there are many; the chosen one open with its tabs.
 */
function TodayCleans({ list, page, lang, ctx, act, reload }: { list: ActiveClean[]; page: CrewPage; lang: Lang; ctx: FieldCtx; act?: Act; reload: () => void }) {
  const tx = TX[lang];
  // The first clean not yet done is the one to work on; after that, the cleaner's choice.
  const [pick, setPick] = useState(() => (list.find(x => !page.field?.[x.key]?.done) ?? list[0])?.key ?? '');
  const a = list.find(x => x.key === pick) ?? list[0];
  const choose = (k: string) => {
    setPick(k);
    // Back to the top of the chosen clean, just under the row that stays on top.
    requestAnimationFrame(() => document.getElementById('today-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  if (!a) return <div className="card no-print"><p className="note">{ic(tx.activeNone)}</p></div>;
  return (
    <div className="card no-print">
      {list.length > 1 && (
        <div className="today-picks" role="tablist">
          {list.map(x => <button key={x.key} role="tab" aria-selected={x.key === a.key} className={x.key === a.key ? 'on' : ''} onClick={() => choose(x.key)}>
            <span className="pick-name"><Icon n="home" /> {ic(x.unit)}</span><small>{ic(x.time ?? '')}{ic(page.field?.[x.key]?.done ? ' · ✅' : '')}</small></button>)}
        </div>
      )}
      <div id="today-card" />
      <CleanCard key={a.key} a={a} page={page} lang={lang} ctx={ctx} act={act} reload={reload} />
    </div>
  );
}

/** The last days' cleans: a list; each opens to finish or fix it, and closes again. */
function PastCleans({ list, page, lang, ctx, act, reload }: { list: ActiveClean[]; page: CrewPage; lang: Lang; ctx: FieldCtx; act?: Act; reload: () => void }) {
  const tx = TX[lang];
  const [open, setOpen] = useState<string | null>(null);
  if (!list.length) return <div className="card no-print"><p className="note">{ic(tx.pastNone)}</p></div>;
  return (
    <div className="card no-print">
      <p className="note">{ic(tx.pastNote)}</p>
      {list.map(a => (
        <div key={a.key} className="past-row">
          <button className="past-head" aria-expanded={open === a.key} onClick={() => setOpen(open === a.key ? null : a.key)}>
            <span><b>{ic(dayLabel(lang, a.date))}</b> · {ic(a.unit)}</span>
            <span className="sub-n">{ic(page.field?.[a.key]?.done ? tx.doneShort : tx.notDoneYet)} {ic(open === a.key ? '▲' : '▼')}</span>
          </button>
          {open === a.key && <PastCard a={a} page={page} lang={lang} ctx={ctx} reload={reload} onClose={() => setOpen(null)} />}
        </div>
      ))}
    </div>
  );
}

/**
 * A clean of the last days, as it was left (the owner: nothing more to
 * report or photograph on it): its photos before and after, done or not,
 * what was taken from the storage, its extras — and an extra can still go in.
 */
function PastCard({ a, page, lang, ctx, reload, onClose }: { a: ActiveClean; page: CrewPage; lang: Lang; ctx: FieldCtx; reload: () => void; onClose?: () => void }) {
  const tx = TX[lang];
  const [extra, setExtra] = useState(false);
  const fs = page.field?.[a.key];
  const photos = page.fieldPhotos?.[a.key] ?? [];
  const extraOk = a.date <= ctx.today && a.date >= ctx.extraFrom;
  const extras = page.extras.filter(e => e.key === a.key && e.status !== 'cancelled');
  if (extra) return <ExtraPanel tx={tx} send={(f, files) => ctx.report({ action: 'addExtra', key: a.key, ...f }, files)}
                                onClose={sent => { setExtra(false); if (sent) reload(); }} />;
  return (
    <div className="clean-card bare">
      <p className={fs?.done ? 'field-ok' : 'note'}>{ic(fs?.done ? tx.doneBy(fs.done.by.replace(/^.*'s team: /, ''), fs.done.at.slice(11, 16)) : tx.notDoneYet)}</p>
      {fs?.supplies && <p className="note">{ic(fs.supplies.none ? tx.takenNone(fromWords(tx, page.places?.[a.key] ?? null)) : `🧴 ${tx.takenCount(fs.supplies.lines)}`)}</p>}
      {(['before', 'after'] as const).map(st => {
        const list = photos.filter(p => p.stage === st);
        return list.length ? <div key={st}>
          <p className="fr-cat">{ic(st === 'before' ? tx.stepBefore : tx.stepAfter)}</p>
          <div className="fr-thumbs">{list.map(p => <CrewImg key={p.id} id={p.id} get={ctx.photo} />)}</div>
        </div> : null;
      })}
      {!photos.length && <p className="note">{ic(tx.noPhotos)}</p>}
      {extras.map(e => <p key={e.id} className={e.status === 'denied' ? 'breach' : 'sub-n'}><Icon n="cash" /> +{ic(money2(e.amount))} — {ic(e.description)} · {ic(tx.extraWord[e.status])}</p>)}
      {extraOk && <button className="fr-btn secondary" onClick={() => setExtra(true)}>{ic(tx.optExtra)}</button>}
      {onClose && <button className="fr-btn secondary" onClick={onClose}>{ic(tx.supClose)}</button>}
    </div>
  );
}

/** A clean's photo, fetched through Kaizen (the team's Drive is not theirs); tap to see it large, tap again to close. */
function CrewImg({ id, get }: { id: string; get: (id: string) => Promise<string> }) {
  const [url, setUrl] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  useEffect(() => {
    let u: string | null = null, live = true;
    get(id).then(x => { u = x; if (live) setUrl(x); else URL.revokeObjectURL(x); }).catch(() => {});
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [id]);
  if (!url) return <span className="fr-thumb loading-thumb" />;
  return <>
    <button className="fr-thumb" onClick={() => setBig(true)}><img src={url} alt="" /></button>
    {big && <button className="photo-big" onClick={() => setBig(false)}><img src={url} alt="" /></button>}
  </>;
}

/** The small buttons a row of "Cleans & pay" offers: the same as in Today / Past / Future. */
interface Quick { active?: ActiveClean; future?: boolean; ctx: FieldCtx; page: CrewPage }
function quickFor(page: CrewPage, key: string, ctx: FieldCtx): Quick | undefined {
  const active = activeCleans(page).find(a => a.key === key);
  if (active) return { active, ctx, page };
  if (page.upcoming.rows.some(r => r.key === key && r.date > page.today)) return { future: true, ctx, page };
  return undefined;
}

/** A row's small buttons, and what they open in place. */
function QuickActions({ q, cleanKey, lang, act, reload }: { q: Quick; cleanKey: string; lang: Lang; act: Act; reload: () => void }) {
  const tx = TX[lang];
  const [open, setOpen] = useState<null | 'clean' | 'report' | 'extra' | 'share' | 'past'>(null);
  const extraOk = !!q.active && q.active.date <= q.ctx.today && q.active.date >= q.ctx.extraFrom;
  const past = !!q.active && q.active.date < q.ctx.today;
  const btn = (k: NonNullable<typeof open>, label: string) =>
    <button className={open === k ? 'small' : 'small secondary'} onClick={() => setOpen(open === k ? null : k)}>{ic(label)}</button>;
  return (
    <div className="quick no-print">
      <div className="quick-row">
        {q.active && past && btn('past', tx.viewClean)}
        {q.active && !past && <>{btn('clean', tx.tabClean)}{btn('report', tx.tabReport)}{extraOk && btn('extra', tx.tabExtra)}</>}
        {!past && btn('share', tx.shareShort)}
        {q.future && <Decline cleanKey={cleanKey} act={act} reload={reload} lang={lang} />}
      </div>
      {open === 'share' && <SharePanel cleanKey={cleanKey} lang={lang} get={q.ctx.shareLink} onClose={() => setOpen(null)} />}
      {open === 'past' && q.active && <PastCard a={q.active} page={q.page} lang={lang} ctx={q.ctx} reload={reload} onClose={() => setOpen(null)} />}
      {open && open !== 'share' && open !== 'past' && q.active &&
        <CleanCard key={open} a={q.active} page={q.page} lang={lang} ctx={q.ctx} act={act} reload={reload} head={false}
                   initialTab={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/**
 * "Can't do it" — top right of the clean (the owner: by the tabs it was in
 * the way of everyday taps). The button opens the form below, full width:
 * a reason, then the turn-down confirmed in place.
 */
const DeclineButton = ({ tx, onClick }: { tx: Tx; onClick: () => void }) =>
  <button className="decline-btn" onClick={onClick}>✕ {ic(tx.cantDoIt)}</button>;

/**
 * "I'll do it" left of "Can't do it" (owner, 2026-10-17): the team sees a ✓ on
 * the board. Once confirmed it reads "✓ Confirmed" — they can still turn it down.
 */
function ConfirmButton({ tx, cleanKey, accepted, act, reload }: { tx: Tx; cleanKey: string; accepted?: string | null; act: Act; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (accepted) return <span className="confirm-btn done"><Icon n="done" /> {ic(tx.confirmedIt)}</span>;
  const go = async () => {
    setBusy(true); setErr(null);
    const res = await act({ action: 'accept', key: cleanKey }).catch(e => ({ ok: false, message: String(e) }));
    setBusy(false);
    if (!res.ok) setErr(res.message ?? null); else reload();
  };
  return <>
    <button className="confirm-btn" disabled={busy} onClick={() => void go()}>✓ {ic(busy ? tx.sending : tx.confirmIt)}</button>
    {err && <span className="breach">{ic(err)}</span>}
  </>;
}

function DeclineForm({ cleanKey, act, reload, lang, onCancel }: { cleanKey: string; act: Act; reload: () => void; lang: Lang; onCancel: () => void }) {
  const tx = TX[lang];
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const decline = async () => {
    setBusy(true); setMsg('');
    const res = await act({ action: 'decline', key: cleanKey, reason }).catch(e => ({ ok: false, message: String(e) }));
    setBusy(false);
    if (!res.ok) { setMsg(res.message ?? tx.notSaved); return; }
    reload();
  };
  return (
    <div className="crew-decide decline-form">
      <input value={reason} maxLength={300} placeholder={tx.whyOptional} onChange={e => setReason(e.target.value)} />
      <button className="small" disabled={busy} onClick={() => void decline()}>{ic(busy ? tx.sending : tx.declineBtn)}</button>
      <button className="small secondary" disabled={busy} onClick={onCancel}>{ic(tx.keepIt)}</button>
      <span className="note">{ic(tx.declineNote)}</span>
      {msg && <span className="breach">{ic(msg)}</span>}
    </div>
  );
}

/** Both together, where there is no header to hold the button (a row's small buttons). */
function Decline({ cleanKey, act, reload, lang }: { cleanKey: string; act: Act; reload: () => void; lang: Lang }) {
  const [open, setOpen] = useState(false);
  return open ? <DeclineForm cleanKey={cleanKey} act={act} reload={reload} lang={lang} onCancel={() => setOpen(false)} />
    : <DeclineButton tx={TX[lang]} onClick={() => setOpen(true)} />;
}

/** Where a clean stands in the field: photos before/after (the Drive folder) and done — for the cleaner and the team. */
function FieldLine({ fs, lang, link = false }: { fs?: CleanFieldState; lang: Lang; /** The team's view: the Drive folder is theirs to open. */ link?: boolean }) {
  if (!fs || (!fs.before && !fs.after && !fs.done)) return null;
  const tx = TX[lang];
  return (
    <div className="sub-n clean-opts">
      {link && fs.folderUrl ? <a href={fs.folderUrl} target="_blank" rel="noreferrer">{ic(tx.stateLine(fs.before, fs.after))}</a> : tx.stateLine(fs.before, fs.after)}
      {fs.done && <> · <b>{ic(tx.stateDone(fs.done.by.replace(/^.*'s team: /, '')))}</b></>}
    </div>
  );
}

/**
 * An extra on this clean, in the same big, one-screen form as the rest: the
 * amount (number keypad), what it was for, the receipt with the same photo
 * buttons. The team approves or denies it; only approved extras are paid.
 */
function ExtraPanel({ tx, send, onClose }: { tx: Tx; send: Send; onClose: (sent: boolean) => void }) {
  const [amount, setAmount] = useState('');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState(false);
  const n = Number(amount);
  const missing = !(n > 0) || n > EXTRA_MAX_AMOUNT ? tx.extraNeedAmount(EXTRA_MAX_AMOUNT) : !text.trim() ? tx.extraNeedWhat : '';
  if (sent) return (
    <div className="fr fr-done" role="status">
      <p className="fr-big">{ic(tx.supDone)}</p><p>{ic(tx.extraSent)}</p>
      <button className="fr-btn" onClick={() => onClose(true)}>{ic(tx.supClose)}</button>
    </div>
  );
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await send({ amount: String(Math.round(n * 100) / 100), description: text.trim() }, await Promise.all(files.map(shrink)));
      if (!r.ok) setErr(r.message ?? tx.notSaved); else setSent(true);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <div className="fr">
      <button className="link fr-back" onClick={() => onClose(false)} disabled={busy}>{ic(tx.supClose)}</button>
      <p className="fr-q">{ic(tx.optExtra)}</p>
      <p className="fr-tip">{ic(tx.extraNote)}</p>
      <p className="fr-q">{ic(tx.extraAmount)}</p>
      <input className="fr-select" type="number" inputMode="decimal" min="0" step="0.01" value={amount} aria-label={tx.extraAmount}
             onChange={e => setAmount(e.target.value)} />
      <p className="fr-q">{ic(tx.extraWhat)}</p>
      <textarea className="fr-text" rows={3} maxLength={300} value={text} onChange={e => setText(e.target.value)} />
      <p className="fr-tip">{ic(tx.supSpeakTip)}</p>
      <p className="fr-q">{ic(tx.receiptOptional)}</p>
      <PhotoPicker tx={tx} files={files} onChange={setFiles} max={5} disabled={busy} />
      <div className="fr-send">
        <button className="fr-btn fr-go" disabled={busy || !!missing} onClick={() => void go()}>{ic(busy ? tx.sending : tx.sendTeam)}</button>
        {missing && <p className="fr-missing">{ic(missing)}</p>}
        {err && <p className="breach" role="alert">{ic(err)}</p>}
      </div>
    </div>
  );
}

/** The link for whoever helps on this clean: WhatsApp first, the phone's share sheet, or copy. */
function SharePanel({ cleanKey, lang, get, onClose }: { cleanKey: string; lang: Lang; get: ShareLink; onClose: () => void }) {
  const tx = TX[lang];
  const [l, setL] = useState<CleanLink | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    get(cleanKey).then(r => { if (r.ok && r.link) setL(r as CleanLink); else setMsg(r.message ?? tx.notSaved); }).catch(e => setMsg(String(e)));
  }, [cleanKey]);
  if (!l) return <div className="fr">{msg ? <p className="breach">{ic(msg)}</p> : <p>{ic(tx.sending)}</p>}
    <button className="fr-btn secondary" onClick={onClose}>{ic(tx.supClose)}</button></div>;
  const day = dayLabel(lang, l.date);
  const text = tx.shareMsg(l.unit, day, l.link);
  return (
    <div className="fr">
      <p className="fr-q">{ic(tx.shareFor(l.unit, day))}</p>
      <p>{ic(tx.shareWhat)} {ic(tx.shareUntil(dayLabel(lang, l.expires)))}</p>
      <div className="share-row">
        <a className="fr-btn share-wa" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer"><Icon n="message" /> {ic(tx.shareWa)}</a>
        {typeof navigator.share === 'function' &&
          <button className="fr-btn secondary" onClick={() => void navigator.share({ text }).catch(() => {})}><Icon n="share" /> {ic(tx.shareMore)}</button>}
        <button className="fr-btn secondary" onClick={() => void navigator.clipboard.writeText(text).then(() => setMsg(tx.shareCopied), () => setMsg(l.link))}>
          <Icon n="clipboard" /> {ic(tx.shareCopy)}</button>
        {msg && <p className="fr-big" style={{ fontSize: 18 }}>{ic(msg)}</p>}
        <button className="fr-btn secondary" onClick={onClose}>{ic(tx.supClose)}</button>
      </div>
    </div>
  );
}

/* ── the calendar ─────────────────────────────────────────────────── */

type CalItem = { date: string; unit: string; mark: string; title: string; tone: 'done' | 'off' | 'flag' | 'ahead' };
/** A unit's name short enough for a phone's calendar cell: "P2-4304" → "4304", "Bobcat House" → "Bobcat". */
const shortUnit = (u: string) => /\d{3,}$/.exec(u.trim())?.[0] ?? u.trim().split(/\s+/)[0]!;

/**
 * A month at a glance: what was done (from the record) and what is coming
 * (only what the page already shows under "Coming up"). The page holds the
 * last two months and the days ahead it shows, so the months it can draw
 * are those.
 */
function CrewCalendar({ page, lang }: { page: CrewPage; lang: Lang }) {
  const tx = TX[lang];
  const pay = (v: number | null) => v == null ? tx.notPriced : money2(v);
  const day = (d: string) => dayLabel(lang, d);
  // Each clean once, with the same status as the Cleans list: today and before from the record
  // (✓ paid, ⚑ flagged, ○ not paid), after today as coming up — the server already sent only
  // what this cleaner may see ahead.
  const next = new Map(page.upcoming.rows.map(r => [r.key, r]));
  const detail = (key: string) => {
    const r = next.get(key);
    return r ? `${r.manual ? tx.manualClean(kindWord(lang, r.manual)) : tx.checkout(r.time)}${r.sameDay ? tx.calNextGuest(r.checkIn) : ''}` : '';
  };
  const items: CalItem[] = [
    ...page.cleans.map(c => {
      const extra = detail(c.key);
      if (c.date > page.today) {
        return { date: c.date, unit: c.unit, mark: next.get(c.key)?.sameDay ? '⚡' : '•', tone: 'ahead' as const,
                 title: `${extra ? `${extra} · ` : ''}${pay(c.price)}` };
      }
      const base = c.voidReason ? { mark: '○', tone: 'off' as const, title: tx.calNotPaid(voidReasonText(lang, c.voidReason)) }
        : c.flagNote ? { mark: '⚑', tone: 'flag' as const, title: `${tx.calFlagged(c.flagNote)} · ${pay(c.price)}` }
        : c.assignment === 'assigned' ? { mark: '✓', tone: 'done' as const, title: `${pay(c.price)}${c.deep ? tx.calDeep : ''}` }
        : { mark: '○', tone: 'off' as const, title: tx.calNotYours };
      return { date: c.date, unit: c.unit, ...base, title: `${extra ? `${extra} · ` : ''}${base.title}` };
    }),
    // Ahead and not in the record yet (beyond the board's window).
    ...page.upcoming.rows.filter(r => !page.cleans.some(c => c.key === r.key))
      .map(r => ({ date: r.date, unit: r.unit, mark: r.sameDay ? '⚡' : '•', tone: 'ahead' as const, title: `${detail(r.key)} · ${pay(r.price)}` }))
  ];
  const months = [...new Set([...items.map(i => i.date.slice(0, 7)), page.today.slice(0, 7)])].sort();
  const [month, setMonth] = useState(page.today.slice(0, 7));
  const [sel, setSel] = useState(page.today);
  const at = months.indexOf(month);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1)), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(first.getUTCDay()).fill(null),
    ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const byDay = new Map<string, CalItem[]>();
  for (const i of items) byDay.set(i.date, [...(byDay.get(i.date) ?? []), i]);

  return (
    <div className="card no-print">
      <div className="crew-cal-head">
        <button className="chip" disabled={at <= 0} onClick={() => setMonth(months[at - 1]!)}>‹</button>
        <h2>{ic(monthTitle(lang, y, m))} <Hint>{ic(tx.calLegend)}{ic(!page.upcoming.enabled && tx.calAuto(page.upcoming.autoDays))}</Hint></h2>
        <button className="chip" disabled={at >= months.length - 1} onClick={() => setMonth(months[at + 1]!)}>›</button>
      </div>
      <div className="crew-cal">
        {DOW_LETTER[lang].map((d, i) => <div key={i} className="crew-cal-dow">{ic(d)}</div>)}
        {cells.map((d, i) => d === null ? <div key={i} /> : (
          <button key={d} className={`crew-cal-day${d === page.today ? ' today' : ''}${d === sel ? ' sel' : ''}`} onClick={() => setSel(d)}>
            <div className="crew-cal-n">{Number(d.slice(8))}</div>
            {(byDay.get(d) ?? []).map((it, j) => (
              <div key={j} className={`crew-cal-item ${it.tone}`}>{ic(it.mark)} {ic(shortUnit(it.unit))}</div>
            ))}
          </button>
        ))}
      </div>
      {/* The day tapped, in full — a cell only has room for a short name. */}
      <div className="crew-cal-detail">
        <b>{ic(day(sel))}</b>
        {(byDay.get(sel) ?? []).length === 0 ? <span className="note">{ic(tx.nothing)}</span> : (
          <ul>{(byDay.get(sel) ?? []).map((it, j) => <li key={j} className={`crew-cal-item ${it.tone}`}>{ic(it.mark)} {ic(it.unit)} — {ic(it.title)}</li>)}</ul>
        )}
      </div>
      {page.upcoming.rows.length > 0 && (
        <div className="button-row">
          <button className="secondary" onClick={() => downloadIcs(page, lang)}>{ic(tx.icsBtn)}</button>
          <Hint>{ic(tx.icsNote)}</Hint>
        </div>
      )}
    </div>
  );
}

/**
 * The coming cleans as an .ics file the phone's calendar opens. Each at its
 * checkout time, an hour and a half long, in the board's time (New York) —
 * written as local time, which is what a cleaner in Texas reads them as.
 */
function downloadIcs(page: CrewPage, lang: Lang) {
  const tx = TX[lang];
  const pay = (v: number | null) => v == null ? tx.notPriced : money2(v);
  const esc = (t: string) => t.replace(/[\\,;]/g, m => `\\${m}`).replace(/\n/g, '\\n');
  const at = (date: string, time: string) => {
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(time.trim());
    let h = m ? Number(m[1]) % 12 + (/pm/i.test(m[3]!) ? 12 : 0) : 10;
    const min = m ? Number(m[2]) : 0;
    return { start: `${date.replace(/-/g, '')}T${String(h).padStart(2, '0')}${String(min).padStart(2, '0')}00`,
             end: (() => { const e = h * 60 + min + 90; h = Math.floor(e / 60); return `${date.replace(/-/g, '')}T${String(h).padStart(2, '0')}${String(e % 60).padStart(2, '0')}00`; })() };
  };
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const events = page.upcoming.rows.map(r => {
    const t = at(r.date, r.time);
    const what = r.manual ? tx.manualClean(kindWord(lang, r.manual)) : tx.icsCheckout;
    return ['BEGIN:VEVENT', `UID:kaizen-${r.key}@kaizen-os`, `DTSTAMP:${stamp}`, `DTSTART:${t.start}`, `DTEND:${t.end}`,
            `SUMMARY:${esc(tx.icsSummary(r.unit, bedsWord(lang, r.beds)))}`,
            `DESCRIPTION:${esc(`${what}${r.manual ? '' : tx.icsNextGuest(clockMins(r.checkIn) != null && clockMins(r.checkIn)! < 16 * 60 ? r.checkIn : DEFAULT_CHECKIN)}.${tx.icsPays(pay(r.price))}`)}`,
            'END:VEVENT'].join('\r\n');
  });
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Kaizen OS//Crew//EN', 'CALSCALE:GREGORIAN', ...events, 'END:VCALENDAR'].join('\r\n');
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  const a = document.createElement('a');
  a.href = url; a.download = `kaizen-cleans-${page.today}.ics`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Upcoming({ page, act, reload, lang, ctx, afterToday = false }: { page: CrewPage; act?: Act; reload: () => void; lang: Lang; ctx?: FieldCtx; afterToday?: boolean }) {
  // In the cleaner's layout today's cleans are worked above ("Your cleans"); here only what is ahead.
  const u = afterToday ? { ...page.upcoming, rows: page.upcoming.rows.filter(r => r.date > page.today) } : page.upcoming;
  const tx = TX[lang];
  const day = (d: string) => dayLabel(lang, d);
  return (
    <div className="card no-print">
      <h2>{ic(tx.comingUp)}{!u.enabled && <> <Hint>{ic(tx.autoNote(u.autoDays))}</Hint></>}</h2>
      {u.loading ? <div className="load-note" role="status"><div className="load-bar" />{ic(lang === 'es' ? 'Leyendo la agenda…' : 'Reading the schedule…')}</div>
        : u.problem ? <p className="banner warn">▲ {ic(u.problem)}</p> : (
        <>
          {u.confirmed && <p><b>{ic(tx.lastUpdate(stampLabel(lang, u.confirmed.at)))}</b></p>}
          {u.confirmed && u.movements.length > 0 && <><b>{ic(tx.changesSince)}</b>
            <ul className="crew-moves">{u.movements.map((m, i) => <li key={i} className={m.kind === 'removed' ? 'breach' : undefined}>
              {ic(MOVE_ICON[m.kind])} {ic(movementFor(lang, m))}</li>)}</ul></>}
          {u.confirmed && u.movements.length === 0 && u.rows.length > 0 && <p className="note">{ic(tx.noChanges)}</p>}
          {u.enabled && <p className="note">{ic(tx.through(u.through ? day(u.through) : '—'))}</p>}
          {!u.rows.length ? <p className="note">{ic(u.enabled ? tx.nothingThrough(u.through ? day(u.through) : tx.theNextDays) : tx.nothingNext(u.autoDays))}</p> : (
            <div className="crew-list">
              {u.rows.map(r => <UpcomingRow key={r.key} r={r} act={act} reload={reload} lang={lang} ctx={ctx} fs={page.field?.[r.key]} address={page.addresses?.[r.key]}
                tag={(() => { const m = u.movements.find(x => x.key === r.key);
                              return !m ? null : m.kind === 'added' ? tx.tagNew : m.kind === 'moved' ? tx.tagMoved(day(m.from)) : m.kind === 'time' ? tx.tagTime : null; })()} />)}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * One clean ahead. Nothing to report on it yet (the owner): the cleaner can
 * send the helper's link now, or turn it down — it goes back to the team.
 */
function UpcomingRow({ r, act, reload, tag, lang, ctx, fs, address }: { r: CrewUpcoming; act?: Act; reload: () => void; tag?: string | null; lang: Lang; ctx?: FieldCtx; fs?: CleanFieldState;
  /** §136: where it is — the codes come on the day. */ address?: string }) {
  const tx = TX[lang];
  const [sharing, setSharing] = useState(false);
  const [declining, setDeclining] = useState(false);
  return (
    <div className="crew-row">
      <div><div className="clean-card-top"><span><b>{ic(dayLabel(lang, r.date))}</b> · {ic(r.unit)}{ic(r.beds ? ` · ${bedsWord(lang, r.beds)}` : '')}</span>
          {act && !declining && <span className="claim-btns"><ConfirmButton tx={tx} cleanKey={r.key} accepted={r.accepted} act={act} reload={reload} />
            <DeclineButton tx={tx} onClick={() => setDeclining(true)} /></span>}</div>
        {tag && <div className={tag.startsWith('○') ? 'sub-n' : 'breach'}>{ic(tag)}</div>}</div>
      <div>
        {ic(r.manual ? tx.manualClean(kindWord(lang, r.manual)) : tx.checkout(r.time))}
        {!r.manual && checkInFlag(tx, r)}
        {r.deep && <span className="ops-flag deep">{ic(tx.deep)}</span>}
        {!!r.tasks?.length && <div className="breach">{ic(tx.fromInspection)}<ul className="crew-moves">{r.tasks.map((t, i) => <li key={i}>{ic(t)}</li>)}</ul></div>}
        {address && <div className="sub-n"><Icon n="pin" /> <a href={`https://maps.google.com/?q=${encodeURIComponent(address)}`} target="_blank" rel="noreferrer">{ic(address)}</a></div>}
      </div>
      <div className="n">{ic(r.price == null ? tx.notPriced : money2(r.price))}</div>
      {declining && act && <DeclineForm cleanKey={r.key} act={act} reload={reload} lang={lang} onCancel={() => setDeclining(false)} />}
      <FieldLine fs={fs} lang={lang} link={!act && !ctx} />
      {ctx && (
        <div className="future-actions no-print">
          {!sharing ? <button className="fr-btn secondary" onClick={() => setSharing(true)}>{ic(tx.optShare)}</button>
            : <SharePanel cleanKey={r.key} lang={lang} get={ctx.shareLink} onClose={() => setSharing(false)} />}
        </div>
      )}
    </div>
  );
}

/** How a "not paid" the team set begins (functions/api/crew-admin.ts) — only those can be put back here. */
const TEAM_VOID = 'not paid by the team — ';

function CleanRow({ c, extras, today, extraFrom, mode, canEdit, act, upload, reload, lang, noExtra = false, fs, quick, photos, getPhoto, photosOpen = false }: {
  c: CrewClean; extras: CrewExtra[]; today: string; extraFrom: string; mode: 'cleaner' | 'team'; canEdit: boolean;
  /** §134: the same small actions as the sections above, on a recent or coming clean of the cleaner's. */ quick?: Quick;
  /** Worked in "Your cleans" above, where its extra is (§134). */ noExtra?: boolean; fs?: CleanFieldState;
  act: Act; upload?: Upload; reload: () => void; lang: Lang;
  /** The team's audit: the clean's photos, seen here instead of in Drive. */
  photos?: { id: string; stage: 'before' | 'after' }[]; getPhoto?: (id: string) => Promise<string>;
  /** Shown from the start — the approvals' pop-up is opened to see them. */ photosOpen?: boolean;
}) {
  const tx: Tx = TX[lang];
  const [seePhotos, setSeePhotos] = useState(photosOpen);
  const [adding, setAdding] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [flagOpen, setFlagOpen] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [deep, setDeep] = useState(c.deep);
  const [amount, setAmount] = useState('');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const billed = isBilled(c, today);
  const upcoming = c.date > today;
  const done = (r: { ok: boolean; message?: string }) => {
    setBusy(false);
    if (!r.ok) { setMsg(r.message ?? tx.notSaved); return; }
    setAdding(false); setVoiding(false); setCorrecting(false); setAmount(''); setText(''); setFiles([]); reload();
  };
  const send = async (body: Record<string, unknown>) => {
    setMsg(''); setBusy(true);
    done(await act(body).catch(e => ({ ok: false, message: String(e) })));
  };
  // With files the request is multipart; the receipts go to Drive before the extra is saved.
  const sendExtra = async () => {
    const fields = { action: 'addExtra', key: c.key, amount: String(Number(amount)), description: text };
    if (!files.length || !upload) return send(fields);
    setMsg(''); setBusy(true);
    done(await upload(fields, files).catch(e => ({ ok: false, message: String(e) })));
  };
  const attach = async (id: string, list: FileList | null) => {
    if (!upload || !list?.length) return;
    setMsg(''); setBusy(true);
    done(await upload({ action: 'attachFile', id }, [...list]).catch(e => ({ ok: false, message: String(e) })));
  };

  return (
    <div className="crew-row">
      <div><b>{ic(dayLabel(lang, c.date))}</b> · {ic(c.unit)}{ic(c.beds ? ` · ${bedsWord(lang, c.beds)}` : '')}{ic(c.deep ? ` · ${tx.deep}` : '')}
        {c.kind !== 'checkout' && <span className="sub-n">{ic(tx.manualTag(kindWord(lang, c.kind)))}</span>}
        <FieldLine fs={fs} lang={lang} link={mode === 'team'} /></div>
      <div>
        {c.voidReason ? <span className="note">{ic(tx.notPaidReason(voidReasonText(lang, c.voidReason)))}</span>
          : upcoming ? <span className="note">{ic(tx.comingUpTag)}</span>
          : billed ? <span>✓ {ic(c.price == null ? tx.notPriced : money2(c.price))}</span>
          : <span className="note">{ic(tx.notYours)}</span>}
        {c.flagNote && !(mode === 'team' && canEdit) && <div className="breach">{ic(tx.flaggedNote(c.flagNote))}</div>}
        {c.editNote && <div className="sub-n">{ic(tx.corrected(c.editNote))}</div>}
        {/* Owner, 2026-10-24: each extra one small line — its words, note and receipts open on a tap. */}
        {extras.map(e => (
          <details key={e.id} className={`crew-extra ${e.status}`}>
            <summary title={e.description}>Extra +{ic(money2(e.amount))} · {ic(tx.extraWord[e.status])}
              {!!e.files?.length && <> <Icon n="clip" /></>}</summary>
            <div className="sub-n">{ic(e.description)}{e.decisionNote && <> · “{ic(e.decisionNote)}”</>}</div>
            <Files files={e.files} />
            {mode === 'cleaner' && e.status === 'pending' && <>
              <label className="link tiny crew-attach">{ic(tx.attach)}
                <input type="file" accept={ACCEPT} multiple hidden disabled={busy} onChange={ev => void attach(e.id, ev.target.files)} /></label>
              <button className="link tiny" disabled={busy} onClick={() => void send({ action: 'cancelExtra', id: e.id })}>{ic(tx.withdraw)}</button>
            </>}
            {mode === 'team' && canEdit && e.status === 'pending' && <Decide id={e.id} onDone={reload} />}
          </details>
        ))}
      </div>
      {quick && <QuickActions q={quick} cleanKey={c.key} lang={lang} act={act} reload={reload} />}
      <div className="crew-actions no-print">
        {/* Recent cleans have their "Extra" tab in "Your cleans" (§134); older ones keep this link. */}
        {mode === 'cleaner' && !noExtra && billed && c.date >= extraFrom && !adding &&
          <button className="link tiny" onClick={() => setAdding(true)}>{ic(tx.addExtra)}</button>}
        {mode === 'team' && canEdit && c.date < today && !correcting &&
          <button className="link tiny" onClick={() => { setCorrecting(true); setDeep(c.deep); setAmount(c.price == null ? '' : String(c.price)); }}>✎ Correct</button>}
        {mode === 'team' && canEdit && c.date < today && !voiding && (c.voidReason
          ? c.voidReason.startsWith(TEAM_VOID) && <button className="link tiny" disabled={busy} onClick={() => void send({ action: 'restorePaid', key: c.key })}>Put back on the pay</button>
          : <button className="link tiny" onClick={() => { setVoiding(true); setText(''); }}>○ Not paid…</button>)}
        {mode === 'team' && canEdit && !c.flagNote && !flagOpen && <button className="link tiny" onClick={() => setFlagOpen(true)}>⚑ Flag…</button>}
        {!!photos?.length && getPhoto &&
          <button className="link tiny" aria-expanded={seePhotos} onClick={() => setSeePhotos(v => !v)}><Icon n="camera" /> {seePhotos ? 'Hide photos' : `Photos (${photos.length})`}</button>}
      </div>
      {seePhotos && photos && getPhoto && <div className="crew-flag">
        {(['before', 'after'] as const).map(st => {
          const list = photos.filter(p => p.stage === st);
          return <div key={st}>
            <p className="fr-cat">{st === 'before' ? 'Before' : 'After'} ({list.length})</p>
            {list.length ? <div className="fr-thumbs">{list.map(p => <CrewImg key={p.id} id={p.id} get={getPhoto} />)}</div>
              : <p className="note">None sent.</p>}
          </div>;
        })}
      </div>}
      {/* Owner, 2026-10-24: the same flag as Movements — with a deduction or a corrected pay. */}
      {mode === 'team' && canEdit && (c.flagNote || flagOpen) && <div className="crew-flag"><FlagControl cleanKey={c.key} flag={c.flagNote}
                                                  open={flagOpen} onClose={() => setFlagOpen(false)} onChanged={() => { setFlagOpen(false); reload(); }}
                                                  date={billed ? c.date : undefined} today={today} price={billed ? c.price : null} hint={false} /></div>}
      {adding && (
        <div className="crew-decide">
          <input className="amt" inputMode="decimal" value={amount} placeholder="$" onChange={e => setAmount(e.target.value)} />
          <input value={text} maxLength={300} placeholder={tx.whatFor} onChange={e => setText(e.target.value)} />
          <label className="crew-attach">{ic(tx.receiptOptional)}
            <input type="file" accept={ACCEPT} multiple onChange={e => setFiles([...(e.target.files ?? [])])} /></label>
          <button className="small" disabled={busy || !(Number(amount) > 0) || Number(amount) > EXTRA_MAX_AMOUNT || !text.trim()}
                  onClick={() => void sendExtra()}>{ic(busy ? tx.sending : tx.sendTeam)}</button>
          <button className="small secondary" onClick={() => setAdding(false)}>{ic(tx.cancel)}</button>
        </div>
      )}
      {correcting && (
        <div className="crew-decide">
          <select value={deep ? 'deep' : 'normal'} onChange={e => setDeep(e.target.value === 'deep')}>
            <option value="normal">normal clean</option><option value="deep">deep clean</option></select>
          <input className="amt" inputMode="decimal" value={amount} placeholder="rate card" onChange={e => setAmount(e.target.value)} />
          <input value={text} maxLength={500} placeholder="Why (the cleaner reads it), e.g. deep was not done" onChange={e => setText(e.target.value)} />
          <button className="small" disabled={busy || !text.trim()}
                  onClick={() => void send({ action: 'editClean', key: c.key, deep, price: amount, note: text })}>Save correction</button>
          <button className="small secondary" onClick={() => setCorrecting(false)}>Cancel</button>
          <span className="note">Blank price = the cleaner's rate for the new type.</span>
        </div>
      )}
      {voiding && (
        <div className="crew-decide">
          <input value={text} maxLength={480} placeholder="Why it is not paid (the cleaner reads it)" onChange={e => setText(e.target.value)} />
          <button className="small" disabled={!text.trim() || busy} onClick={() => void send({ action: 'notPaid', key: c.key, note: text })}>Take off the pay</button>
          <button className="small secondary" onClick={() => setVoiding(false)}>Cancel</button>
        </div>
      )}
      {msg && <div className="breach">{ic(msg)}</div>}
    </div>
  );
}

/** The invoice Kaizen builds — printed or saved as PDF from the browser. */
function InvoiceView({ page, lang }: { page: CrewPage; lang: Lang }) {
  const inv = page.invoice;
  const tx = TX[lang];
  const kind = page.cleaner.invoicePeriod;
  const paid = payNote(lang, inv.period, kind);
  // The work, said in the cleaner's language from the clean itself.
  const work = (key: string, fallback: string) => {
    const c = page.cleans.find(x => x.key === key);
    return c ? workText(lang, c) : fallback;
  };
  return (
    <div className="card crew-invoice">
      <div className="crew-invoice-head">
        <div><h2>Invoice {ic(inv.number)}</h2>
          <div>{ic(tx.from)}: <b>{ic(page.cleaner.name)}</b></div>
          <div>{ic(tx.to)}: <b>Kaizen Guest Properties</b></div>
          <div>{ic(tx.period)}: {ic(periodLabel(lang, inv.period, kind))} ({ic(inv.period.from)} – {ic(inv.period.to)})</div>
          <div>{ic(tx.paid)}: <b>{ic(paid)}</b></div></div>
        <button className="secondary no-print" onClick={() => window.print()}>{ic(tx.print)}</button>
      </div>
      {inv.open && <p className="note">{ic(tx.open(dayLabel(lang, inv.period.to), paid))}</p>}
      <table className="units compact">
        <thead><tr><th>{ic(tx.colDate)}</th><th>{ic(tx.colUnit)}</th><th>{ic(tx.colWork)}</th><th className="n">{ic(tx.colAmount)}</th></tr></thead>
        <tbody>
          {inv.lines.map(l => (
            <Fragment key={l.key}>
              <tr><td>{ic(l.date)}</td><td>{ic(l.unit)}</td><td>{ic(work(l.key, l.what))}{ic(l.flag ? ' ⚑' : '')}</td>
                <td className="n">{l.amount == null ? <span className="note">{ic(tx.notPriced)}</span> : money2(l.amount)}</td></tr>
              {inv.extras.filter(e => e.key === l.key).map(e => (
                <tr key={e.id}><td></td><td></td><td>{ic(tx.extraLine(e.description))}</td><td className="n">{ic(money2(e.amount))}</td></tr>
              ))}
            </Fragment>
          ))}
          {!inv.lines.length && <tr><td colSpan={4} className="note">{ic(tx.noPaid)}</td></tr>}
        </tbody>
        <tfoot>
          <tr><td colSpan={3}>{ic(tx.cleans)}</td><td className="n">{ic(money2(inv.cleansTotal))}</td></tr>
          {inv.extrasTotal > 0 && <tr><td colSpan={3}>{ic(tx.approvedExtras)}</td><td className="n">{ic(money2(inv.extrasTotal))}</td></tr>}
          <tr><td colSpan={3}><b>{ic(tx.total)}</b></td><td className="n"><b>{ic(money2(inv.total))}</b></td></tr>
        </tfoot>
      </table>
      {inv.unpriced > 0 && <p className="breach">{ic(tx.unpriced(inv.unpriced))}</p>}
      {inv.pendingExtras > 0 && <p className="note">{ic(tx.pendingExtras(inv.pendingExtras))}</p>}
      {inv.excluded.length > 0 && (
        <div className="note">{ic(tx.notPaidIn)}
          <ul>{inv.excluded.map(x => <li key={x.key}>{ic(x.date)} · {ic(x.unit)} — {ic(voidReasonText(lang, x.reason))}</li>)}</ul></div>
      )}
    </div>
  );
}
