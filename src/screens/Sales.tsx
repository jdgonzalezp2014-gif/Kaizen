/**
 * Sales & Growth → Pipeline (owner, 2026-12-19). Owners whose property Kaizen wants to manage. Two views of the same
 * leads: the Call list (what is due today, best first — where a closer spends the day) and the Board (every open stage,
 * drag a card to move it). A lead opens in a pop-up: one tap to log a call and its outcome, which sets the next date
 * (src/lib/sales.ts `afterTouch`). Leads arrive as a CSV (Grok's, or any sheet) through Import.
 *
 * Call of 2026-12-13 (owner + Derek + Shannon): scrape → filter → first text by Quo → get them on the phone → walkthrough with
 * the closer → sign. So two more views: Outreach (who has not had the first text; send a batch) and Agenda (calls and
 * walkthroughs booked). Every conversation aims at the walkthrough: it is where the deal closes.
 */
import { useEffect, useMemo, useState } from 'react';
import './sales.css';
import { Hint } from '../components/Hint.tsx';
import { Icon } from '../components/Icon.tsx';
import { Modal } from '../components/Modal.tsx';
import { money } from '../lib/format.ts';
import {
  APPT_KINDS, csvTemplate, DEFAULT_INTRO_AGENT, DEFAULT_INTRO_OWNER, dueState, fillIntro, LOST_REASONS, OPEN_STAGES, OUTCOMES, pickIntro,
  QUALIFY, qualFlags, readLeadsCsv, showPhone, STAGES, stageLabel, type Outcome, type Stage,
} from '../lib/sales.ts';
import { segments } from '../lib/sms.ts';

export interface Lead {
  id: number; stage: Stage; owner_name: string | null; phone: string; email: string | null; address: string | null; city: string | null;
  zip: string | null; property_type: string | null; beds: number | null; baths: number | null; listing_kind: string | null;
  listing_type: 'rent' | 'sale' | null; furnished: boolean | null; price_drops: number | null; contact_role: string | null;
  contact_company: string | null; intro_sent_at: string | null; replied_at: string | null; qual: Record<string, string>;
  asking: number | null; days_listed: number | null; listing_url: string | null; fit_score: number | null; fit_reason: string | null;
  est_monthly: number | null; assigned_to: string | null; est_annual: number | null; est_adr: number | null; est_occupancy: number | null;
  est_owner_net: number | null; est_url: string | null; est_at: string | null;
  est_comps: { name: string; bedrooms: number | null; revenue: number | null; occupancy: number | null; adr: number | null; url: string | null }[] | null; next_at: string | null; attempts: number; dnc: boolean;
  lost_reason: string | null; notes: string | null; stage_at: string; created_at: string;
}
interface Activity { id: number; kind: string; outcome: string | null; body: string | null; by_email: string | null; at: string }
interface Appt {
  id: number; lead_id: number; kind: 'call' | 'visit'; starts_at: string; minutes: number; with_who: string | null; location: string | null;
  status: 'scheduled' | 'done' | 'no-show' | 'cancelled'; notes: string | null; owner_name: string | null; phone: string; address: string | null; city: string | null;
}
interface OutreachSettings {
  quo_from: string | null; live: boolean; sender_name: string | null; intro_owner: string; intro_agent: string;
  showcase_url: string | null; booking_url: string | null; daily_cap: number; closers: string[]; cohost_pct: number | null;
}
interface ImportRow { id: number; source: string; label: string | null; rows_in: number; added: number; updated: number; skipped: number; created_at: string }

const api = async (body?: unknown, query = '') => {
  const r = await fetch(`/api/sales${query}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return r.json() as Promise<Record<string, any>>;
};
/** A POST that never throws: a network failure comes back as { ok: false, message }. */
const post = (body: unknown): Promise<Record<string, any>> => api(body).catch(e => ({ ok: false, message: String(e) }));

const TZ = 'America/Chicago';
const apptDay = (t: string) => new Date(t).toLocaleDateString('en-CA', { timeZone: TZ });
const apptTime = (t: string) => new Date(t).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const maps = (q: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const when = (t: string) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const leadName = (l: Lead) => l.owner_name || (l.phone ? showPhone(l.phone) : l.address) || `Lead #${l.id}`;
const place = (l: Lead) => [l.address, l.city].filter(Boolean).join(', ');
const facts = (l: Lead) => [
  l.beds != null ? `${l.beds} bd` : null, l.baths != null ? `${l.baths} ba` : null, l.property_type,
  l.asking != null ? money(l.asking) : null, l.days_listed != null ? `${l.days_listed} days listed` : null,
].filter(Boolean).join(' · ');

export function Sales({ canEdit }: { canEdit: boolean }) {
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [imports, setImports] = useState<ImportRow[]>([]);
  const [today, setToday] = useState('');
  const [err, setErr] = useState('');
  const [view, setView] = useState<'calls' | 'outreach' | 'agenda' | 'board'>('calls');
  const [appts, setAppts] = useState<Appt[]>([]);
  const [settings, setSettings] = useState<OutreachSettings | null>(null);
  const [hasQuo, setHasQuo] = useState(false);
  const [hasBnb, setHasBnb] = useState(false);
  const [introsToday, setIntrosToday] = useState(0);
  const [setup, setSetup] = useState(false);
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [importing, setImporting] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);

  const load = () => api().then(r => {
    if (r.ok) {
      setLeads(r.leads); setImports(r.imports); setToday(r.today); setAppts(r.appointments); setSettings(r.settings);
      setHasQuo(r.hasQuoKey); setHasBnb(r.hasBnbcalc); setIntrosToday(r.introsToday); setErr('');
    } else setErr(r.message ?? 'Could not load.');
  }).catch(e => setErr(String(e)));
  useEffect(() => { void load(); }, []);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const digits = s.replace(/\D/g, '');
    return (leads ?? []).filter(l => !s || [l.owner_name, l.address, l.city, l.zip, l.email, l.listing_kind].some(v => v?.toLowerCase().includes(s))
      || (digits.length >= 3 && l.phone.includes(digits)));
  }, [leads, q]);

  const calls = useMemo(() => shown
    .filter(l => OPEN_STAGES.includes(l.stage) || l.stage === 'nurture')
    .filter(l => !l.dnc && l.next_at && l.next_at <= today)
    .sort((a, b) => (a.next_at! < b.next_at! ? -1 : a.next_at! > b.next_at! ? 1 : 0) || (b.fit_score ?? -1) - (a.fit_score ?? -1)), [shown, today]);

  const n = (st: Stage) => (leads ?? []).filter(l => l.stage === st).length;
  const toText = useMemo(() => shown.filter(l => l.phone && !l.dnc && !l.intro_sent_at && (l.stage === 'new' || l.stage === 'contacting' || l.stage === 'nurture'))
    .sort((a, b) => (b.fit_score ?? -1) - (a.fit_score ?? -1) || Number(!!b.furnished) - Number(!!a.furnished)), [shown]);
  const upcoming = appts.filter(a => a.status === 'scheduled' && apptDay(a.starts_at) >= today);
  const checkReplies = async () => {
    setNote('Checking replies…');
    const r = await post({ action: 'replies' });
    setNote(r.ok ? `${r.checked} checked · ${r.replied} replied${r.optedOut ? ` · ${r.optedOut} opted out (marked Do not contact)` : ''}` : '');
    if (!r.ok) setErr(r.message); else void load();
  };
  const overdue = calls.filter(l => l.next_at! < today).length;
  const lead = leads?.find(l => l.id === open) ?? null;

  const move = async (id: number, stage: Stage) => {
    if (stage === 'lost') { setOpen(id); return; }     // a reason is asked in the lead's pop-up
    const r = await api({ action: 'move', id, stage });
    if (!r.ok) setErr(r.message); void load();
  };

  return (
    <section className="sales">
      <div className="sales-head">
        <h2>Pipeline <Hint label="Pipeline">Owners whose property we want to manage. A lead comes in through Import (Grok's CSV or any sheet),
          gets its first call the same day, and moves New → Contacting → Qualified → Proposal → Walkthrough → Contract → Won.
          The Call list shows who is due today, overdue first, then the best fit. Open a lead and log each call with its outcome:
          the next date is set for you (no answer: again in 1, 2, 2, 3, 4, 6, 7 days; after that it goes to Nurture for 60 days).
          "Talked" moves a new lead to Qualified. On the Board, drag a card to another stage. Lost always asks why.
          Do not contact marks an owner who asked not to be called — they leave the Call list for good.</Hint></h2>
        <div className="sales-acts">
          {canEdit && <button className="ghost small" onClick={() => void checkReplies()} title="Read the sales number's Quo threads for answers to the first text">
            <Icon n="message" /> Check replies</button>}
          {canEdit && <button className="ghost small" onClick={() => setSetup(true)}><Icon n="gear" /> Outreach settings</button>}
          {canEdit && <button className="primary small" onClick={() => setImporting(true)}><Icon n="file" /> Import leads</button>}
        </div>
      </div>

      {err && <p className="banner error">{err}</p>}
      {note && <p className="banner ok">{note} <button className="link" onClick={() => setNote('')}>✕</button></p>}
      {settings && !settings.live && <p className="banner"><Icon n="lock" /> Texts are <b>staged</b>: Send runs and logs everything but nothing leaves
        Quo. Switch them live in Outreach settings.</p>}

      <div className="sales-kpis">
        <Kpi label="Due today" value={calls.length} sub={overdue ? `${overdue} overdue` : 'none overdue'} warn={overdue > 0} />
        <Kpi label="To text" value={toText.length} sub={`${introsToday} of ${settings?.daily_cap ?? 50} sent today`} />
        <Kpi label="Booked" value={upcoming.length} sub="calls + walkthroughs ahead" />
        <Kpi label="In talks" value={n('qualified') + n('proposal') + n('walkthrough')} sub="qualified to walkthrough" />
        <Kpi label="Contract" value={n('contract')} sub="waiting to sign" />
        <Kpi label="Won" value={n('won')} sub="last 120 days" good />
      </div>

      <div className="sales-bar">
        <div className="seg" role="tablist">
          <button className={`chip ${view === 'calls' ? 'active' : ''}`} role="tab" aria-selected={view === 'calls'} onClick={() => setView('calls')}>
            <Icon n="phone" /> Call list{calls.length ? ` · ${calls.length}` : ''}</button>
          <button className={`chip ${view === 'board' ? 'active' : ''}`} role="tab" aria-selected={view === 'board'} onClick={() => setView('board')}>
            <Icon n="layers" /> Board</button>
          <button className={`chip ${view === 'outreach' ? 'active' : ''}`} role="tab" aria-selected={view === 'outreach'} onClick={() => setView('outreach')}>
            <Icon n="message" /> Outreach{toText.length ? ` · ${toText.length}` : ''}</button>
          <button className={`chip ${view === 'agenda' ? 'active' : ''}`} role="tab" aria-selected={view === 'agenda'} onClick={() => setView('agenda')}>
            <Icon n="calendar" /> Agenda{upcoming.length ? ` · ${upcoming.length}` : ''}</button>
        </div>
        <input className="sales-search" type="search" placeholder="Search name, phone, address, city…" value={q} onChange={e => setQ(e.target.value)} />
      </div>

      {leads === null && !err && <div className="load-note" role="status"><div className="load-bar" />Loading…</div>}
      {leads?.length === 0 && (
        <div className="sales-empty card">
          <Icon n="users" />
          <p><b>No leads yet.</b> Import Grok's CSV to start.{' '}
            <button className="link" onClick={() => download('leads-template.csv', csvTemplate())}>Download the CSV template</button></p>
        </div>
      )}

      {leads && leads.length > 0 && view === 'calls' && (
        calls.length === 0 ? <p className="note">Nobody due today. ✓</p> : (
          <div className="sales-calls">
            {calls.map(l => <LeadCard key={l.id} l={l} today={today} onOpen={() => setOpen(l.id)} showStage />)}
          </div>
        )
      )}

      {leads && leads.length > 0 && view === 'board' && (
        <div className="sales-board">
          {[...OPEN_STAGES, 'nurture' as Stage, 'won' as Stage, 'lost' as Stage].map(st => {
            const col = shown.filter(l => l.stage === st);
            const meta = STAGES.find(s => s.key === st)!;
            return (
              <div key={st} className={`sales-col ${st}`}
                   onDragOver={e => { if (canEdit && drag != null) e.preventDefault(); }}
                   onDrop={e => { e.preventDefault(); const id = drag; setDrag(null); if (id != null && leads.find(x => x.id === id)?.stage !== st) void move(id, st); }}>
                <div className="sales-col-head">
                  <b>{meta.label}</b> <span className="sub-n">{col.length}</span>
                  <Hint label={meta.label}>{meta.goal}</Hint>
                </div>
                <div className="sales-col-body">
                  {col.slice(0, 80).map(l => (
                    <div key={l.id} draggable={canEdit} onDragStart={() => setDrag(l.id)} onDragEnd={() => setDrag(null)}>
                      <LeadCard l={l} today={today} onOpen={() => setOpen(l.id)} compact />
                    </div>
                  ))}
                  {col.length > 80 && <p className="note">+{col.length - 80} more — search to narrow.</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {leads && leads.length > 0 && view === 'outreach' && settings && (
        <Outreach leads={toText} settings={settings} hasQuo={hasQuo} left={Math.max(0, settings.daily_cap - introsToday)} canEdit={canEdit}
                  onOpen={setOpen} onDone={msg => { setNote(msg); void load(); }} onSetup={() => setSetup(true)} />
      )}
      {view === 'agenda' && <Agenda appts={appts} today={today} canEdit={canEdit} onOpen={setOpen} onChanged={load} />}

      {imports.length > 0 && (
        <details className="sales-imports">
          <summary>Imports <span className="sub-n">{imports.length}</span></summary>
          {imports.map(i => (
            <div key={i.id} className="sales-import-row">
              <span>{i.label || (i.source === 'paste' ? 'Pasted rows' : 'CSV')}</span>
              <span className="sub-n">{when(i.created_at)} · {i.added} new · {i.updated} updated · {i.skipped} skipped</span>
            </div>
          ))}
        </details>
      )}

      {lead && <LeadPop lead={lead} today={today} canEdit={canEdit} settings={settings} hasBnb={hasBnb} appts={appts.filter(a => a.lead_id === lead.id)}
                        onClose={() => setOpen(null)} onChanged={load} />}
      {setup && settings && <SetupPop settings={settings} hasQuo={hasQuo} onClose={() => setSetup(false)} onSaved={() => { setSetup(false); void load(); }} />}
      {importing && <ImportPop onClose={() => setImporting(false)} onDone={() => { setImporting(false); void load(); }} />}
    </section>
  );
}

function Kpi({ label, value, sub, warn, good }: { label: string; value: number; sub: string; warn?: boolean; good?: boolean }) {
  return (
    <div className={`sales-kpi card ${warn ? 'warn' : ''} ${good ? 'good' : ''}`}>
      <span className="sales-kpi-label">{label}</span>
      <b className="sales-kpi-n">{value}</b>
      <span className="sub-n">{warn && <Icon n="alert" />} {sub}</span>
    </div>
  );
}

function Due({ next, today }: { next: string | null; today: string }) {
  const s = dueState(next, today);
  if (s === 'none') return null;
  return <span className={`sales-due ${s}`}><Icon n={s === 'overdue' ? 'alert' : 'clock'} />{s === 'overdue' ? `Overdue · ${day(next!)}` : s === 'today' ? 'Today' : day(next!)}</span>;
}

function Score({ s }: { s: number | null }) {
  if (s == null) return null;
  return <span className={`sales-score ${s >= 8 ? 'hi' : s >= 5 ? 'mid' : 'lo'}`} title="Fit score from Grok, 0–10">{s}<small>/10</small></span>;
}

function LeadCard({ l, today, onOpen, compact, showStage }: { l: Lead; today: string; onOpen: () => void; compact?: boolean; showStage?: boolean }) {
  return (
    <button type="button" className={`sales-card ${compact ? 'compact' : ''} ${l.dnc ? 'dnc' : ''}`} onClick={onOpen}>
      <div className="sales-card-top">
        <b className="sales-card-name">{leadName(l)}</b>
        <Score s={l.fit_score} />
      </div>
      {place(l) && <span className="sales-card-line"><Icon n="pin" /> {place(l)}</span>}
      {!compact && facts(l) && <span className="sales-card-line sub-n">{facts(l)}</span>}
      <div className="sales-card-foot">
        {l.listing_type && <span className="sales-tag">{l.listing_type === 'rent' ? 'For rent' : 'For sale'}</span>}
        {l.furnished && <span className="sales-tag hot" title="Furnished: the easiest onboarding — top priority"><Icon n="chair" /> Furnished</span>}
        {l.contact_role === 'agent' && <span className="sales-tag" title={l.contact_company ?? 'The listing agent, not the owner'}>Agent</span>}
        {l.replied_at && <span className="sales-tag stage"><Icon n="message" /> Replied</span>}
        {showStage && <span className="sales-tag stage">{stageLabel(l.stage)}</span>}
        {l.attempts > 0 && <span className="sub-n" title="Tries without an answer">{l.attempts} tries</span>}
        {l.dnc ? <span className="sales-due overdue"><Icon n="ban" />Do not contact</span> : <Due next={l.next_at} today={today} />}
      </div>
    </button>
  );
}

function LeadPop({ lead: l, today, canEdit, settings, hasBnb, appts, onClose, onChanged }: {
  lead: Lead; today: string; canEdit: boolean; settings: OutreachSettings | null; hasBnb: boolean; appts: Appt[]; onClose: () => void; onChanged: () => void;
}) {
  const [acts, setActs] = useState<Activity[] | null>(null);
  const [kind, setKind] = useState<'call' | 'sms' | 'email'>('call');
  const [body, setBody] = useState('');
  const [callback, setCallback] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [lostWhy, setLostWhy] = useState('');
  const [est, setEst] = useState(l.est_monthly?.toString() ?? '');

  const loadActs = () => api(undefined, `?lead=${l.id}`).then(r => setActs(r.ok ? r.activities : []));
  useEffect(() => { void loadActs(); }, [l.id]);

  const run = async (b: Record<string, unknown>) => {
    setBusy(true); setMsg('');
    const r = await post({ id: l.id, ...b });
    setBusy(false);
    if (!r.ok) { setMsg(r.message ?? 'Could not save.'); return false; }
    onChanged(); void loadActs(); return true;
  };
  const touch = async (outcome: Outcome) => {
    if (await run({ action: 'touch', kind, outcome, body, callbackOn: callback || null })) { setBody(''); setCallback(''); }
  };

  return (
    <Modal title={leadName(l)} onClose={onClose} wide>
      <div className="sales-pop">
        <div className="sales-pop-info">
          <div className="sales-pop-contact">
            {l.phone && <a className="sales-big-link" href={`tel:${l.phone}`}><Icon n="phone" /> {showPhone(l.phone)}</a>}
            {l.phone && <a className="link" href={`sms:${l.phone}`}><Icon n="message" /> Text</a>}
            {l.email && <a className="link" href={`mailto:${l.email}`}><Icon n="mail" /> {l.email}</a>}
          </div>
          {place(l) && <p><Icon n="pin" /> {place(l)}{l.zip ? ` ${l.zip}` : ''}</p>}
          {facts(l) && <p className="sub-n">{facts(l)}{l.listing_kind ? ` · ${l.listing_kind}` : ''}</p>}
          {l.listing_url && <p><a className="link" href={l.listing_url} target="_blank" rel="noreferrer"><Icon n="link" /> Open the listing ↗</a></p>}
          {(l.contact_role || l.contact_company) && <p className="sub-n"><Icon n="user" /> {l.contact_role === 'agent' ? 'Listing agent' : l.contact_role === 'owner' ? 'Owner'
            : l.contact_role === 'manager' ? 'Property manager' : 'Contact'}{l.contact_company ? ` · ${l.contact_company}` : ''}</p>}
          {(l.furnished || l.price_drops) && <p className="sub-n">{l.furnished ? 'Furnished' : ''}{l.furnished && l.price_drops ? ' · ' : ''}
            {l.price_drops ? `${l.price_drops} price cut${l.price_drops === 1 ? '' : 's'}` : ''}</p>}
          {l.fit_score != null && <p className="sales-fit"><Score s={l.fit_score} /> {l.fit_reason}</p>}

          <div className="sales-pop-row">
            <label>Stage
              <select value={l.stage} disabled={!canEdit || busy} onChange={e => { const s = e.target.value as Stage; if (s !== 'lost') void run({ action: 'move', stage: s }); else setLostWhy(LOST_REASONS[0]!); }}>
                {STAGES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </label>
            <label>Next touch
              <input type="date" value={l.next_at ?? ''} disabled={!canEdit || busy} onChange={e => void run({ action: 'update', fields: { next_at: e.target.value || null } })} />
            </label>
            <label>Projected / month <Hint label="Projected income">Our projected short-term-rental gross a month for this house — the number the
              proposal is built on. Compare it with what they get now (the asking rent).</Hint>
              <input inputMode="decimal" placeholder="$" value={est} disabled={!canEdit} onChange={e => setEst(e.target.value)}
                     onBlur={() => { if (est !== (l.est_monthly?.toString() ?? '')) void run({ action: 'update', fields: { est_monthly: est.replace(/[$,]/g, '') || null } }); }} />
            </label>
          </div>
          {lostWhy && (
            <div className="sales-lost">
              <label>Why was it lost?
                <select value={lostWhy} onChange={e => setLostWhy(e.target.value)}>{LOST_REASONS.map(r => <option key={r}>{r}</option>)}</select>
              </label>
              <button className="danger small" disabled={busy} onClick={async () => { if (await run({ action: 'move', stage: 'lost', lostReason: lostWhy })) setLostWhy(''); }}>Mark lost</button>
              <button className="link" onClick={() => setLostWhy('')}>Cancel</button>
            </div>
          )}
          {l.stage === 'lost' && l.lost_reason && <p className="sub-n">Lost: {l.lost_reason}</p>}
          {l.asking != null && l.est_monthly != null && (
            <p className="sales-delta"><Icon n="dollar" /> Projected {money(l.est_monthly)} vs. asking {money(l.asking)}
              {' '}<b>({l.est_monthly >= l.asking ? '+' : ''}{money(l.est_monthly - l.asking)} / month)</b></p>
          )}
          <label className="sales-dnc">
            <input type="checkbox" checked={l.dnc} disabled={!canEdit || busy} onChange={e => void run({ action: 'update', fields: { dnc: e.target.checked } })} />
            Do not contact <Hint label="Do not contact">The owner asked not to be contacted, or the number is on the Do Not Call list. The lead leaves the
              Call list and no touch can be logged. Check the national list before calling numbers from a new batch.</Hint>
          </label>
        </div>

        <EstimateCard lead={l} canEdit={canEdit} hasBnb={hasBnb} onChanged={() => { onChanged(); void loadActs(); }} />
        <Qualify lead={l} canEdit={canEdit} onChanged={onChanged} />
        {canEdit && !l.dnc && <Book lead={l} today={today} closers={settings?.closers ?? []} appts={appts} onChanged={onChanged} />}
        {!canEdit && appts.length > 0 && <ApptList appts={appts} />}
        <Texts lead={l} canEdit={canEdit} settings={settings} onChanged={() => { onChanged(); void loadActs(); }} />

        {canEdit && !l.dnc && (
          <div className="sales-log card">
            <div className="sales-log-head">
              <b>Log a touch</b>
              <div className="seg">
                {(['call', 'sms', 'email'] as const).map(k => (
                  <button key={k} className={`chip ${kind === k ? 'active' : ''}`} onClick={() => setKind(k)}>
                    <Icon n={k === 'call' ? 'phone' : k === 'sms' ? 'message' : 'mail'} /> {k === 'call' ? 'Call' : k === 'sms' ? 'Text' : 'Email'}
                  </button>
                ))}
              </div>
            </div>
            <textarea rows={2} placeholder="What was said (optional)" value={body} onChange={e => setBody(e.target.value)} />
            <label className="sales-callback">Call back on <input type="date" min={today} value={callback} onChange={e => setCallback(e.target.value)} /></label>
            <div className="sales-outcomes">
              {OUTCOMES.map(o => (
                <button key={o.key} className={`small ${o.key === 'connected' ? 'primary' : o.key === 'not-interested' || o.key === 'wrong-number' ? 'ghost danger-text' : 'secondary'}`}
                        disabled={busy} onClick={() => void touch(o.key)}>{o.label}</button>
              ))}
              <button className="small ghost" disabled={busy || !body.trim()} onClick={async () => { if (await run({ action: 'note', body })) setBody(''); }}>
                <Icon n="note" /> Note only</button>
            </div>
            {msg && <p className="banner error">{msg}</p>}
          </div>
        )}

        <div className="sales-history">
          <b>History</b>
          {acts === null ? <p className="note">Loading…</p> : acts.length === 0 ? <p className="note">Nothing logged yet.</p> : (
            <ul>
              {acts.map(a => (
                <li key={a.id}>
                  <Icon n={a.kind === 'call' || a.kind === 'voicemail' ? 'phone' : a.kind === 'sms' ? 'message' : a.kind === 'email' ? 'mail'
                    : a.kind === 'stage' ? 'layers' : a.kind === 'import' ? 'file' : a.kind === 'appointment' ? 'calendar' : 'note'} />
                  <span>
                    <b>{a.kind === 'stage' ? 'Stage' : a.kind === 'import' ? 'Import' : a.kind[0]!.toUpperCase() + a.kind.slice(1)}</b>
                    {a.outcome && ` · ${OUTCOMES.find(o => o.key === a.outcome)?.label ?? OUTCOME_WORDS[a.outcome] ?? a.outcome}`}
                    {a.body && <> — {a.kind === 'stage' ? a.body.replace(/\b(new|contacting|qualified|proposal|walkthrough|contract|won|nurture|lost)\b/g, s => stageLabel(s)) : a.body}</>}
                    <span className="sub-n"> · {when(a.at)}{a.by_email ? ` · ${a.by_email.split('@')[0]}` : ''}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {canEdit && (
          <p className="sales-remove">
            <button className="link danger-text" disabled={busy} onClick={async () => { if (confirm('Remove this lead and its history? Use Lost instead if it was a real owner.') && await run({ action: 'remove' })) onClose(); }}>
              <Icon n="trash" /> Remove lead</button>
          </p>
        )}
      </div>
    </Modal>
  );
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

function ImportPop({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [label, setLabel] = useState('');
  const [source, setSource] = useState<'csv' | 'paste'>('csv');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Record<string, any> | null>(null);
  const preview = useMemo(() => text.trim() ? readLeadsCsv(text) : null, [text]);

  const file = (f: File | undefined) => {
    if (!f) return;
    setSource('csv'); if (!label) setLabel(f.name.replace(/\.csv$/i, ''));
    void f.text().then(setText);
  };
  const go = async () => {
    setBusy(true);
    const r = await post({ action: 'import', csv: text, label, source });
    setBusy(false); setRes(r);
  };

  return (
    <Modal title="Import leads" onClose={res?.ok ? onDone : onClose} wide>
      <div className="sales-import">
        {res?.ok ? (
          <>
            <p className="banner ok"><b>{res.added}</b> new lead{res.added === 1 ? '' : 's'} · <b>{res.updated}</b> already in (filled in, stage kept)
              {res.skipped?.length ? <> · <b>{res.skipped.length}</b> skipped</> : null}</p>
            {res.skipped?.length > 0 && <ul className="sales-skips">{res.skipped.slice(0, 20).map((s: any, i: number) => <li key={i}>{s.row ? `Row ${s.row}: ` : ''}{s.why}</li>)}</ul>}
            <button className="primary" onClick={onDone}>Done</button>
          </>
        ) : (
          <>
            <p className="note">A CSV with a header row; a phone or an address is required.{' '}
              <button className="link" onClick={() => download('leads-template.csv', csvTemplate())}>Download the template</button>
              <Hint label="The CSV">Columns (any order, extra ones are ignored): owner_name, phone, email, address, city, zip, property_type, beds, baths,
                listing_kind (FRBO / FSBO / expired …), asking (rent or price), days_listed, listing_url, fit_score (0–10), fit_reason, notes.
                Common names also work (Name, Phone Number, Days on Market, Zillow URL…). A phone already in the pipeline is not duplicated:
                its stage and history stay, empty fields are filled, and Grok's score and reason are refreshed. Rows are not called or
                texted by importing — they land in New, due today.</Hint></p>
            <div className="sales-import-in">
              <label className="sales-file"><Icon n="file" /> Choose a CSV file
                <input type="file" accept=".csv,text/csv" onChange={e => file(e.target.files?.[0])} /></label>
              <span className="sub-n">or paste the rows below</span>
            </div>
            <textarea rows={6} className="mono" placeholder="owner_name,phone,address,city,…" value={text}
                      onChange={e => { setText(e.target.value); setSource('paste'); }} />
            <label>Batch name <input placeholder="e.g. Frisco FRBO 30+ days — Dec 19" value={label} onChange={e => setLabel(e.target.value)} /></label>
            {preview && (
              <div className="sales-preview">
                <p><b>{preview.leads.length}</b> lead{preview.leads.length === 1 ? '' : 's'} to import
                  {preview.skipped.length > 0 && <> · <b>{preview.skipped.length}</b> skipped</>}
                  {preview.unknown.length > 0 && <span className="sub-n"> · ignored columns: {preview.unknown.join(', ')}</span>}</p>
                {preview.skipped.length > 0 && <ul className="sales-skips">{preview.skipped.slice(0, 8).map((s, i) => <li key={i}>Row {s.row}: {s.why}</li>)}</ul>}
                {preview.leads.length > 0 && (
                  <div className="sales-preview-table">
                    <table><thead><tr><th>Owner</th><th>Phone</th><th>Property</th><th>Kind</th><th>Fit</th></tr></thead>
                      <tbody>{preview.leads.slice(0, 6).map((l, i) => (
                        <tr key={i}><td>{l.owner_name ?? '—'}</td><td>{l.phone ? showPhone(l.phone) : '—'}</td>
                          <td>{[l.address, l.city].filter(Boolean).join(', ') || '—'}</td><td>{l.listing_kind ?? '—'}</td><td>{l.fit_score ?? '—'}</td></tr>
                      ))}</tbody></table>
                    {preview.leads.length > 6 && <p className="sub-n">+{preview.leads.length - 6} more</p>}
                  </div>
                )}
              </div>
            )}
            {res && !res.ok && <p className="banner error">{res.message}</p>}
            <div className="sales-import-go">
              <button className="primary" disabled={busy || !preview?.leads.length} onClick={() => void go()}>
                {busy ? 'Importing…' : `Import ${preview?.leads.length ?? 0} lead${preview?.leads.length === 1 ? '' : 's'}`}</button>
              <button className="ghost" onClick={onClose}>Cancel</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

const OUTCOME_WORDS: Record<string, string> = {
  'intro-sent': 'First text sent', 'intro-staged': 'First text (staged, not sent)', 'intro-failed': 'First text failed',
  'text-sent': 'Sent', 'text-staged': 'Staged, not sent', 'text-failed': 'Failed', replied: 'They replied', 'opted-out': 'Opted out (STOP)',
};

/** Outreach: leads with a phone that have not had the first text, best first. Select, check the message, send. */
function Outreach({ leads, settings, hasQuo, left, canEdit, onOpen, onDone, onSetup }: {
  leads: Lead[]; settings: OutreachSettings; hasQuo: boolean; left: number; canEdit: boolean;
  onOpen: (id: number) => void; onDone: (msg: string) => void; onSetup: () => void;
}) {
  const cap = settings.live ? Math.min(left, 50) : 50;
  const [picked, setPicked] = useState<Set<number>>(() => new Set(leads.slice(0, cap).map(l => l.id)));
  const [dnc, setDnc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const first = leads.find(l => picked.has(l.id)) ?? leads[0];
  const ctx = { sender: settings.sender_name, showcase_url: settings.showcase_url, booking_url: settings.booking_url };
  const sample = first ? fillIntro(pickIntro(first.contact_role, settings.intro_owner, settings.intro_agent), first, ctx) : '';
  const toggle = (id: number) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else if (n.size < cap) n.add(id); return n; });
  const ready = settings.live ? hasQuo && !!settings.quo_from : true;

  const send = async () => {
    setBusy(true); setErr('');
    const r = await post({ action: 'intro', ids: [...picked], dncChecked: dnc });
    setBusy(false);
    if (!r.ok) { setErr(r.message); return; }
    onDone(r.live ? `${r.sent} first text${r.sent === 1 ? '' : 's'} sent${r.failed ? ` · ${r.failed} failed: ${r.details.join('; ')}` : ''}`
      : `${r.staged} first text${r.staged === 1 ? '' : 's'} staged (not sent — texts are not live). See each lead's history.`);
  };

  if (!leads.length) return <p className="note">Everyone with a phone has had the first text. ✓</p>;
  return (
    <div className="sales-outreach">
      <div className="sales-out-head card">
        <div>
          <b>First text</b> <Hint label="First text">The first message to an owner or listing agent, sent by Quo from the sales number. It names the street
            and the days on market, and offers a free income estimate — the goal is a reply, then a call, then the walkthrough. Agents get their own
            version ("you keep the listing"). Up to the daily cap a day; each lead is texted once. After it goes out the lead is in Contacting, due
            tomorrow for a call. Replies: press Check replies; STOP marks the lead Do not contact.</Hint>
          <p className="sales-sample">{sample || '—'}</p>
          <span className="sub-n">{segments(sample).count} segment(s) · example for {first ? leadName(first) : '—'} · edit in Outreach settings</span>
        </div>
        {canEdit && (
          <div className="sales-out-go">
            <label className="sales-dnc"><input type="checkbox" checked={dnc} onChange={e => setDnc(e.target.checked)} />
              These numbers were checked against the Do Not Call list</label>
            {!ready && <p className="banner error"><Icon n="alert" /> Quo needs its key (Settings → Integrations) and a sales number.{' '}
              <button className="link" onClick={onSetup}>Outreach settings</button></p>}
            <button className="primary" disabled={busy || !dnc || !picked.size || !ready || (settings.live && !left)} onClick={() => void send()}>
              {busy ? 'Sending…' : `${settings.live ? 'Send' : 'Stage'} ${picked.size} first text${picked.size === 1 ? '' : 's'}`}</button>
            <span className="sub-n">{settings.live ? `${left} left today (cap ${settings.daily_cap})` : 'Staged: nothing leaves Quo'}</span>
          </div>
        )}
      </div>
      <div className="sales-out-list">
        {leads.slice(0, 300).map(l => (
          <div key={l.id} className={`sales-out-row ${picked.has(l.id) ? 'on' : ''}`}>
            {canEdit && <input type="checkbox" checked={picked.has(l.id)} onChange={() => toggle(l.id)} aria-label={`Pick ${leadName(l)}`} />}
            <button className="link sales-out-name" onClick={() => onOpen(l.id)}>{leadName(l)}</button>
            <span className="sub-n">{place(l)}</span>
            <span className="sales-out-tags">
              {l.listing_type && <span className="sales-tag">{l.listing_type === 'rent' ? 'For rent' : 'For sale'}</span>}
              {l.furnished && <span className="sales-tag hot"><Icon n="chair" /> Furnished</span>}
              {l.contact_role === 'agent' && <span className="sales-tag">Agent</span>}
              {l.days_listed != null && <span className="sub-n">{l.days_listed} d</span>}
              <Score s={l.fit_score} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The closer's agenda: what is booked, by day. Done / No-show / Cancel on each. */
function Agenda({ appts, today, canEdit, onOpen, onChanged }: { appts: Appt[]; today: string; canEdit: boolean; onOpen: (id: number) => void; onChanged: () => void }) {
  const [past, setPast] = useState(false);
  const list = appts.filter(a => past ? apptDay(a.starts_at) < today || a.status !== 'scheduled' : a.status === 'scheduled' && apptDay(a.starts_at) >= today);
  const days = [...new Set(list.map(a => apptDay(a.starts_at)))];
  const set = async (a: Appt, status: Appt['status']) => { await api({ action: 'appt', apptId: a.id, status }); onChanged(); };
  return (
    <div className="sales-agenda">
      <div className="sales-bar">
        <b>Agenda</b> <Hint label="Agenda">Calls and walkthroughs booked from a lead (Book in its pop-up), in Central time. Booking a walkthrough moves the lead
          to Walkthrough; a call, to Qualified. After it: Done, or No-show (the lead is due again today). The walkthrough is where the deal closes —
          bring the income estimate and the management agreement.</Hint>
        <button className={`chip ${!past ? 'active' : ''}`} onClick={() => setPast(false)}>Ahead</button>
        <button className={`chip ${past ? 'active' : ''}`} onClick={() => setPast(true)}>Past 14 days</button>
      </div>
      {!list.length && <p className="note">{past ? 'Nothing in the last 14 days.' : 'Nothing booked. Book a call or a walkthrough from a lead.'}</p>}
      {days.map(d => (
        <div key={d} className="sales-agenda-day">
          <h4>{d === today ? 'Today' : day(d)} <span className="sub-n">{new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' })}</span></h4>
          {list.filter(a => apptDay(a.starts_at) === d).map(a => (
            <div key={a.id} className={`sales-appt card ${a.kind} ${a.status}`}>
              <span className="sales-appt-time">{apptTime(a.starts_at)}<small>{a.minutes} min</small></span>
              <span className="sales-appt-main">
                <b><Icon n={a.kind === 'visit' ? 'home' : 'phone'} /> {a.kind === 'visit' ? 'Walkthrough' : 'Call'} · </b>
                <button className="link" onClick={() => onOpen(a.lead_id)}>{a.owner_name || (a.phone ? showPhone(a.phone) : a.address) || `Lead #${a.lead_id}`}</button>
                <span className="sub-n">{a.with_who ? `with ${a.with_who}` : ''}{a.location ? <> · <a className="link" href={maps(a.location)} target="_blank" rel="noreferrer">{a.location} ↗</a></> : ''}</span>
                {a.notes && <span className="sub-n">{a.notes}</span>}
              </span>
              <span className="sales-appt-acts">
                {a.status !== 'scheduled' ? <span className="sales-tag">{a.status === 'done' ? 'Done' : a.status === 'no-show' ? 'No-show' : 'Cancelled'}</span> : canEdit && <>
                  <button className="small secondary" onClick={() => void set(a, 'done')}><Icon n="check" /> Done</button>
                  <button className="small ghost" onClick={() => void set(a, 'no-show')}>No-show</button>
                  <button className="link tiny" onClick={() => void set(a, 'cancelled')}>Cancel</button></>}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function ApptList({ appts }: { appts: Appt[] }) {
  return <ul className="sales-appt-mini">{appts.map(a => <li key={a.id}><Icon n={a.kind === 'visit' ? 'home' : 'phone'} />
    {a.kind === 'visit' ? 'Walkthrough' : 'Call'} · {day(apptDay(a.starts_at))} {apptTime(a.starts_at)}{a.with_who ? ` · ${a.with_who}` : ''}
    {a.status !== 'scheduled' && <span className="sub-n"> · {a.status}</span>}</li>)}</ul>;
}

/** Book a call or the walkthrough at the property. */
function Book({ lead: l, today, closers, appts, onChanged }: { lead: Lead; today: string; closers: string[]; appts: Appt[]; onChanged: () => void }) {
  const [kind, setKind] = useState<'call' | 'visit'>(l.stage === 'qualified' || l.stage === 'proposal' ? 'visit' : 'call');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('10:00');
  const [withWho, setWith] = useState(closers[0] ?? '');
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState('');
  const [open, setOpen] = useState(false);
  const go = async () => {
    setMsg('');
    const r = await post({ action: 'book', id: l.id, kind, date, time, with: withWho, notes,
      minutes: APPT_KINDS.find(k => k.key === kind)!.minutes });
    if (!r.ok) { setMsg(r.message); return; }
    setOpen(false); setDate(''); setNotes(''); onChanged();
  };
  return (
    <div className="sales-book card">
      <div className="sales-log-head">
        <b><Icon n="calendar" /> Appointments</b>
        {!open && <button className="small secondary" onClick={() => setOpen(true)}>Book</button>}
      </div>
      {appts.length > 0 && <ApptList appts={appts} />}
      {open && (
        <div className="sales-book-form">
          <div className="seg">{APPT_KINDS.map(k => <button key={k.key} className={`chip ${kind === k.key ? 'active' : ''}`} onClick={() => setKind(k.key)}>
            <Icon n={k.key === 'visit' ? 'home' : 'phone'} /> {k.label}</button>)}</div>
          <div className="sales-pop-row">
            <label>Day <input type="date" min={today} value={date} onChange={e => setDate(e.target.value)} /></label>
            <label>Time (Central) <input type="time" value={time} onChange={e => setTime(e.target.value)} /></label>
            <label>With
              {closers.length ? <select value={withWho} onChange={e => setWith(e.target.value)}>{closers.map(c => <option key={c}>{c}</option>)}<option value="">Someone else</option></select>
                : <input placeholder="Who goes / calls" value={withWho} onChange={e => setWith(e.target.value)} />}
            </label>
          </div>
          <input placeholder={kind === 'visit' ? `At ${[l.address, l.city].filter(Boolean).join(', ') || 'the property'} — notes (gate code, who meets you…)` : 'Notes'}
                 value={notes} onChange={e => setNotes(e.target.value)} />
          {msg && <p className="banner error">{msg}</p>}
          <div className="sales-import-go"><button className="primary small" disabled={!date} onClick={() => void go()}>Book {kind === 'visit' ? 'walkthrough' : 'call'}</button>
            <button className="link" onClick={() => setOpen(false)}>Cancel</button></div>
        </div>
      )}
    </div>
  );
}

/** What to learn on the first call — one tap per answer; red flags show, the closer decides. */
function Qualify({ lead: l, canEdit, onChanged }: { lead: Lead; canEdit: boolean; onChanged: () => void }) {
  const [q, setQ] = useState<Record<string, string>>(l.qual ?? {});
  useEffect(() => setQ(l.qual ?? {}), [l.id]);
  const pick = async (k: string, v: string) => {
    const next = { ...q, [k]: q[k] === v ? '' : v };
    Object.keys(next).forEach(x => { if (!next[x]) delete next[x]; });
    setQ(next);
    await api({ action: 'qual', id: l.id, qual: next }); onChanged();
  };
  const flags = qualFlags(q);
  return (
    <details className="sales-qual card" open={l.stage === 'qualified' || l.stage === 'contacting'}>
      <summary><b>Qualify</b> <span className="sub-n">{Object.keys(q).length}/{QUALIFY.length}</span>
        {flags.map(f => <span key={f} className="sales-due overdue"><Icon n="warning" />{f}</span>)}
        <Hint label="Qualify">Ask these on the first call. We manage empty homes for owners who want income, hands-off. Red flags: the owner lives there,
          they do not decide, the HOA bans short stays, or they want to check on the house themselves. Many contacts are listing agents: ask for the
          owner's goal, and offer them to keep the listing. Ask how many properties they have — owners with several are the best clients.</Hint></summary>
      <div className="sales-qual-grid">
        {QUALIFY.map(k => (
          <div key={k.key} className="sales-qual-row">
            <span className="sub-n">{k.q}</span>
            <div className="seg">{k.options.map(o => <button key={o} disabled={!canEdit} className={`chip ${q[k.key] === o ? 'active' : ''}`} onClick={() => void pick(k.key, o)}>{o}</button>)}</div>
          </div>
        ))}
      </div>
    </details>
  );
}

/** The SMS thread with the sales number (read from Quo on demand) and a box to answer. */
function Texts({ lead: l, canEdit, settings, onChanged }: { lead: Lead; canEdit: boolean; settings: OutreachSettings | null; onChanged: () => void }) {
  const [thread, setThread] = useState<{ id: string; at: string; incoming: boolean; body: string }[] | null>(null);
  const [terr, setTerr] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [dnc, setDnc] = useState(false);
  const read = () => api(undefined, `?lead=${l.id}&thread=1`).then(r => { setThread(r.thread ?? []); setTerr(r.threadError ?? ''); });
  if (!l.phone) return null;
  const intro = settings ? fillIntro(pickIntro(l.contact_role, settings.intro_owner, settings.intro_agent), l,
    { sender: settings.sender_name, showcase_url: settings.showcase_url, booking_url: settings.booking_url }) : '';
  const send = async (b: Record<string, unknown>) => {
    setBusy(true); setTerr('');
    const r = await post({ id: l.id, ...b });
    setBusy(false);
    if (!r.ok) { setTerr(r.message); return; }
    setBody(''); onChanged(); if (thread) void read();
  };
  return (
    <div className="sales-texts card">
      <div className="sales-log-head">
        <b><Icon n="message" /> Texts {settings && !settings.live && <span className="sales-tag">staged</span>}</b>
        <button className="link" onClick={() => void read()}>{thread ? 'Refresh' : 'Show the thread'}</button>
      </div>
      {thread && (thread.length ? <ul className="sales-thread">{thread.map(m => <li key={m.id} className={m.incoming ? 'in' : 'out'}>
        <span>{m.body}</span><small>{when(m.at)}</small></li>)}</ul> : !terr && <p className="note">No texts with this number yet.</p>)}
      {terr && <p className="banner error">{terr}</p>}
      {canEdit && !l.dnc && !l.intro_sent_at && intro && (
        <div className="sales-intro-one">
          <p className="sales-sample">{intro}</p>
          <label className="sales-dnc"><input type="checkbox" checked={dnc} onChange={e => setDnc(e.target.checked)} /> Checked against Do Not Call</label>
          <button className="small primary" disabled={busy || !dnc} onClick={() => void send({ action: 'intro', dncChecked: true })}>
            {settings?.live ? 'Send first text' : 'Stage first text'}</button>
        </div>
      )}
      {canEdit && !l.dnc && (l.intro_sent_at || l.replied_at) && (
        <div className="sales-reply">
          <textarea rows={2} placeholder="Answer by text…" value={body} onChange={e => setBody(e.target.value)} />
          <button className="small primary" disabled={busy || !body.trim()} onClick={() => void send({ action: 'sms', body })}>
            {settings?.live ? 'Send' : 'Stage'}</button>
          <span className="sub-n">{segments(body).count} segment(s)</span>
        </div>
      )}
    </div>
  );
}

/** Outreach settings: the Quo sales number, the two first texts, links, the daily cap, who goes to walkthroughs. */
function SetupPop({ settings, hasQuo, onClose, onSaved }: { settings: OutreachSettings; hasQuo: boolean; onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState({ ...settings, closersText: settings.closers.join(', ') });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const sample = { owner_name: 'Maria Lopez', address: '4521 Pecan Hollow Dr', city: 'Frisco', days_listed: 94 };
  const ctx = { sender: s.sender_name, showcase_url: s.showcase_url, booking_url: s.booking_url };
  const set = (k: string, v: unknown) => setS(x => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true); setMsg('');
    const r = await post({ action: 'settings', settings: { ...s, closers: s.closersText.split(',') } });
    setBusy(false);
    if (!r.ok) setMsg(r.message); else onSaved();
  };
  const tpl = (k: 'intro_owner' | 'intro_agent', label: string, def: string) => {
    const filled = fillIntro(s[k] || def, sample, ctx);
    const seg = segments(filled).count;
    return (
      <label>{label}
        <textarea rows={3} value={s[k]} onChange={e => set(k, e.target.value)} />
        <span className="sub-n">Example: {filled}</span>
        <span className={seg > 2 ? 'sales-warn' : 'sub-n'}>{seg} segment(s){seg > 2 ? ' — keep it to 2: longer texts cost more and get filtered' : ''}
          {!/stop/i.test(s[k] || def) ? ' · add "Reply STOP to opt out"' : ''}</span>
        <button className="link tiny" onClick={() => set(k, def)}>Back to the default</button>
      </label>
    );
  };
  return (
    <Modal title="Outreach settings" onClose={onClose} wide>
      <div className="sales-import">
        {!hasQuo && <p className="banner error"><Icon n="alert" /> Quo has no API key — add it in Settings → Integrations.</p>}
        <div className="sales-pop-row">
          <label>Sales number in Quo <Hint label="Sales number">A Quo number only for owner leads (+1… or its PN… id), apart from the guests' line,
            so answers do not mix with guests. The Quo key is the one in Settings → Integrations.</Hint>
            <input placeholder="+1…" value={s.quo_from ?? ''} onChange={e => set('quo_from', e.target.value)} /></label>
          <label>Sender name <input placeholder="Shannon" value={s.sender_name ?? ''} onChange={e => set('sender_name', e.target.value)} /></label>
          <label>First texts a day <input type="number" min={1} max={500} value={s.daily_cap} onChange={e => set('daily_cap', Number(e.target.value))} /></label>
          <label>Our management fee % <Hint label="Fee">Sent to BNBCalc with each estimate, so the report shows the owner's net after our fee.
            Blank = BNBCalc's default.</Hint>
            <input inputMode="decimal" placeholder="e.g. 20" value={s.cohost_pct ?? ''} onChange={e => set('cohost_pct', e.target.value)} /></label>
        </div>
        <p className="note">Placeholders: {'{first_name} {street} {city} {days} {sender} {link} {booking}'} — one left empty is dropped cleanly.
          <Hint label="Why this text">It names their street and days on market (we looked at their home), offers one easy thing (a free income estimate)
            and asks a yes/no question. No link in the first text: carriers filter cold texts with links — send the showcase once they answer.</Hint></p>
        {tpl('intro_owner', 'First text — owner', DEFAULT_INTRO_OWNER)}
        {tpl('intro_agent', 'First text — listing agent', DEFAULT_INTRO_AGENT)}
        <div className="sales-pop-row">
          <label>Showcase link {'{link}'} <input placeholder="https://… (management page, before/after, numbers)" value={s.showcase_url ?? ''} onChange={e => set('showcase_url', e.target.value)} /></label>
          <label>Book-a-call link {'{booking}'} <input placeholder="https://…" value={s.booking_url ?? ''} onChange={e => set('booking_url', e.target.value)} /></label>
        </div>
        <label>Who goes to walkthroughs <input placeholder="Shannon, Derek" value={s.closersText} onChange={e => set('closersText', e.target.value)} /></label>
        <label className="sales-dnc"><input type="checkbox" checked={s.live} onChange={e => set('live', e.target.checked)} />
          Texts are live <Hint label="Live">Off: Send runs the whole path and logs the text as staged; nothing leaves Quo. Turn on after reading a few
            staged texts. Texting cold numbers is regulated (TCPA): Do Not Call check, the opt-out in every first text, STOP honoured at once.</Hint></label>
        {msg && <p className="banner error">{msg}</p>}
        <div className="sales-import-go"><button className="primary" disabled={busy} onClick={() => void save()}>Save</button>
          <button className="ghost" onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}

/** The proposal's number: BNBCalc's co-hosting analysis for this house — revenue, rate, occupancy, comps, a report to show. */
function EstimateCard({ lead: l, canEdit, hasBnb, onChanged }: { lead: Lead; canEdit: boolean; hasBnb: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [guests, setGuests] = useState('');
  const missing = !l.address ? 'an address' : !l.beds ? 'its bedrooms' : '';
  const run = async () => {
    setBusy(true); setErr('');
    const r = await post({ action: 'estimate', id: l.id, guests: Number(guests) || undefined });
    setBusy(false);
    if (!r.ok) setErr(r.message); else onChanged();
  };
  return (
    <div className="sales-est card">
      <div className="sales-log-head">
        <b><Icon n="dollar" /> Income estimate</b>
        <Hint label="Income estimate">BNBCalc's co-hosting analysis for this address and its rooms: what the home would earn a year as a managed
          short-term rental, the nightly rate, occupancy, the owner's net after our fee (set in Outreach settings) and the closest comparables.
          Open the report to show the owner at the walkthrough. Each estimate costs $0.20 at BNBCalc; run it once the lead is qualified.
          Guests default to 2 a bedroom + 2.</Hint>
        {l.est_url && <a className="link" href={l.est_url} target="_blank" rel="noreferrer">Open the report ↗</a>}
      </div>
      {l.est_annual != null ? (
        <>
          <div className="sales-est-nums">
            <span><b>{money(l.est_annual)}</b><small>a year</small></span>
            <span><b>{money(l.est_monthly)}</b><small>a month</small></span>
            {l.est_adr != null && <span><b>{money(l.est_adr)}</b><small>a night</small></span>}
            {l.est_occupancy != null && <span><b>{Math.round(l.est_occupancy)}%</b><small>occupied</small></span>}
            {l.est_owner_net != null && <span><b>{money(l.est_owner_net)}</b><small>owner's net / yr</small></span>}
          </div>
          {l.asking != null && l.listing_type === 'rent' && l.est_monthly != null && (
            <p className="sales-delta">vs. {money(l.asking)} long-term rent asked → <b>{l.est_monthly >= l.asking ? '+' : ''}{money(l.est_monthly - l.asking)} a month gross</b></p>)}
          {(l.est_comps ?? []).length > 0 && <ul className="sales-comps">{l.est_comps!.map((c, i) => <li key={i}>
            {c.url ? <a className="link" href={c.url} target="_blank" rel="noreferrer">{c.name}</a> : c.name}
            <span className="sub-n"> · {c.bedrooms ?? '?'} bd{c.revenue != null ? ` · ${money(c.revenue)}/yr` : ''}{c.occupancy != null ? ` · ${Math.round(c.occupancy)}%` : ''}</span></li>)}</ul>}
          <span className="sub-n">BNBCalc · {l.est_at ? when(l.est_at) : ''}</span>
        </>
      ) : <p className="note">{missing ? `Needs ${missing} first.` : hasBnb ? 'Not estimated yet.' : 'Add the BNBCalc key in Settings → Integrations.'}</p>}
      {canEdit && hasBnb && !missing && (
        <div className="sales-est-go">
          <input inputMode="numeric" placeholder={`Guests (${Math.round((l.beds ?? 0) * 2 + 2)})`} value={guests} onChange={e => setGuests(e.target.value)} />
          <button className="small secondary" disabled={busy} onClick={() => void run()}>{busy ? 'Estimating…' : l.est_annual != null ? 'Estimate again ($0.20)' : 'Estimate with BNBCalc ($0.20)'}</button>
        </div>
      )}
      {err && <p className="banner error">{err}</p>}
    </div>
  );
}
