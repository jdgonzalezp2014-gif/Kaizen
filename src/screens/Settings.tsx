import { setParams } from '../components/useUrlState.ts';
import { useEffect, useRef, useState } from 'react';
import { Hint } from '../components/Hint.tsx';
import {
  getSettings, saveSettings, syncUnits, pullCleanings,
  type Account, type Connection, type CleaningMatch, type Member, type MemberAudit,
  type RoleDef, type PermissionDef, saveRole, deleteRole, getDrive, driveAction, type DriveStatus
} from '../api.ts';
import { ImportPanel } from './ImportPanel.tsx';
import { SlackPanel } from '../components/SlackPanel.tsx';
import { GuestAiPanel } from '../components/GuestAiPanel.tsx';
import { AiTasksPanel } from '../components/AiTasksPanel.tsx';
import { addStripeDomain, getInboxSettings, getPayouts, getSlack, getStripeDomains, type StripeDomain, newIngestToken, pullFeed, runCron, type FeedResult, type CronResult, type StripeStatus } from '../api.ts';
import { integrations, type IntegrationFlags } from '../lib/integrations.ts';
import { sanitize, segments } from '../lib/sms.ts';
import { Icon } from '../components/Icon.tsx';

/**
 * Onboarding for a host who is not us.
 *
 * Credentials are entered here rather than in a deployment's environment
 * — that is the difference between one installation and something you
 * can sell. The key is write-only from the browser's side: it travels in,
 * never back out, so the field shows whether one is stored, never what.
 */
export function Settings() {
  const [account, setAccount] = useState<Account | null>(null);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [user, setUser] = useState('');
  const [members, setMembers] = useState<Member[]>([]);
  const [audit, setAudit] = useState<MemberAudit[]>([]);
  const [roles, setRoles] = useState<RoleDef[]>([]);
  const [catalog, setCatalog] = useState<PermissionDef[]>([]);
  const [hostawayId, setHostawayId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [status, setStatus] = useState<{ kind: 'ok' | 'error' | 'busy'; text: string } | null>(null);

  const load = async () => {
    try {
      const r = await getSettings();
      setAccount(r.account);
      setConnection(r.connection);
      setUser(r.user);
      setHostawayId(r.account?.hostawayAccountId ?? '');
      setMembers(r.members ?? []);
      setAudit(r.audit ?? []);
      setRoles(r.roles ?? []);
      setCatalog(r.catalog ?? []);
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };
  useEffect(() => { void load(); }, []);

  // An ops member never reaches this screen — the tab is not drawn and
  // the route refuses POST — but if they arrive by URL they should see a
  // sentence, not a blank page or a crash on a null account.
  if (account === null && user) {
    return (
      <div className="card">
        <h2>Settings</h2>
        <p className="note">
          Signed in as {user}. Your role does not include settings, so there is nothing to
          configure here. Ask an admin if you need more.
        </p>
      </div>
    );
  }

  const save = async () => {
    setStatus({ kind: 'busy', text: 'Verifying against Hostaway…' });
    const r = await saveSettings({
      hostawayAccountId: hostawayId || undefined,
      hostawayApiKey: apiKey || undefined,
      targetNetPerUnit: account?.targetNetPerUnit,
      occFloorPct: account?.occFloorPct,
      stayNights: account?.stayNights,
      fwdStudyDays: account?.fwdStudyDays,
      cleaningsCsvUrl: account?.cleaningsCsvUrl ?? ''
    });
    if (r.ok) {
      setApiKey('');                       // never keep it in memory once stored
      setStatus({ kind: 'ok', text: 'Saved.' });
      await load();
    } else {
      setStatus({ kind: 'error', text: r.error ?? 'Could not save.' });
    }
  };

  const runSync = async () => {
    setStatus({ kind: 'busy', text: 'Pulling listings from Hostaway…' });
    const r = await syncUnits();
    setStatus(r.ok
      ? { kind: 'ok', text: `${r.fetched} listing(s): ${r.active} active.` }
      : { kind: 'error', text: r.error ?? 'Sync failed.' });
    await load();
  };

  if (!account) return <div className="card"><p className="note">Loading…</p></div>;

  // Integrations (owner, 2026-11-15: "a menu where each one unfolds"): every outside service in one list,
  // its settings open under its row — the rest of Settings stays about how this company works.
  const integrationsMenu = <IntegrationsPanel account={account} panels={{
    hostaway: <>
      <div className="card">
        <h2>Hostaway connection <Hint>Your own Hostaway credentials. They are encrypted before storage and never sent back to
          this page — the field below shows whether a key is saved, not what it is.</Hint></h2>

        <div className={`banner ${connection?.ok ? 'ok' : 'warn'}`}>
          {connection?.ok ? '● ' : '○ '}{connection?.message}
        </div>

        <label>
          Hostaway account ID
          <input value={hostawayId} onChange={e => setHostawayId(e.target.value)}
                 placeholder="e.g. 12345" />
        </label>

        <label>
          API key
          <input type="password" value={apiKey} onChange={e => setApiKey(e.target.value)}
                 placeholder={account.hasHostawayKey ? 'Stored — type to replace' : 'Not set yet'} />
        </label>

        <div className="row">
          <button onClick={() => void save()}>Save and verify</button>
          <button className="secondary" onClick={() => void runSync()}
                  disabled={!account.hasHostawayKey}>
            Sync listings
          </button>
        </div>
      </div>
    </>,
    stripe: <StripePanel account={account} onSaved={() => void load()} />,
    slack: <SlackPanel />,
    drive: <DrivePanel />,
    ai: <><GeminiPanel account={account} onSaved={() => void load()} /><AiTasksPanel /></>,
    quo: <AlertsPanel account={account} onSaved={() => void load()} />,
    guestai: <GuestAiPanel />,
    bnbcalc: <BnbcalcPanel account={account} onSaved={() => void load()} />,
  }} />;

  return (
    <>
      {integrationsMenu}

      <div className="card">
        <h2>Targets <Hint>The portfolio target is <b>computed</b>, never stored: active units × the per-unit
          figure. Taking a unit offline moves the target rather than making the portfolio look
          like it missed.</Hint></h2>
        <div className="row">
          <label>
            Net per unit / month
            <input type="number" value={account.targetNetPerUnit}
                   onChange={e => setAccount({ ...account, targetNetPerUnit: Number(e.target.value) })} />
          </label>
          <label>
            Occupancy floor %
            <input type="number" value={account.occFloorPct}
                   onChange={e => setAccount({ ...account, occFloorPct: Number(e.target.value) })} />
          </label>
          <label>
            Quoted stay (nights)
            <input type="number" value={account.stayNights}
                   onChange={e => setAccount({ ...account, stayNights: Number(e.target.value) })} />
          </label>
          <label>
            Study window (days)
            <input type="number" value={account.fwdStudyDays}
                   onChange={e => setAccount({ ...account, fwdStudyDays: Number(e.target.value) })} />
          </label>
        </div>
        <p className="note">About the study window <Hint>The study window is how far ahead the Units screen looks by default — the nights a price
          change can still affect.</Hint></p>
        <button onClick={() => void save()}>Save targets</button>
      </div>

      <CleaningsPanel account={account} onAccount={setAccount} />

      <DailyFilePanel account={account} onSaved={() => void load()} />

      <RepositoryPanel account={account} onSaved={() => void load()} />


      <MembersPanel members={members} audit={audit} user={user} roles={roles} onSaved={() => void load()} />

      <RolesPanel roles={roles} catalog={catalog} onSaved={() => void load()} />


      <FeedPanel account={account} onSaved={() => void load()} />

      <IngestPanel account={account} onSaved={() => void load()} />

      <ImportPanel onDone={() => void load()} />

      {status && (
        <div className={`banner ${status.kind === 'error' ? 'error' : status.kind === 'ok' ? 'ok' : 'warn'}`}>
          {status.text}
        </div>
      )}
      <p className="note">Signed in as {user}</p>
    </>
  );
}

/**
 * The cleanings sheet.
 *
 * What a cleaner is PAID, which Hostaway does not know — its
 * `cleaningFee` is what the guest is charged. Both are needed and they
 * are not the same number.
 *
 * Always previewed before it writes. A name in the sheet that matches no
 * unit is shown, never guessed at: "CL 1446" and "CL1446" are the same
 * apartment, but "Cabin 2" and "Cabin 3" are not.
 */
function CleaningsPanel({ account, onAccount }: {
  account: Account; onAccount: (a: Account) => void;
}) {
  const [url, setUrl] = useState(account.cleaningsCsvUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ matched: CleaningMatch[]; unmatched: string[] } | null>(null);
  const [msg, setMsg] = useState('');

  const run = async (commit: boolean) => {
    setBusy(true); setMsg('');
    const r = await pullCleanings(url.trim(), commit);
    setBusy(false);
    if (!r.ok) { setMsg(r.message ?? r.error ?? 'Failed.'); setPreview(null); return; }
    if (r.dryRun) { setPreview({ matched: r.matched ?? [], unmatched: r.unmatched ?? [] }); setMsg(r.message ?? ''); }
    else {
      setPreview(null);
      setMsg(`${r.updated} unit(s) updated.`);
      onAccount({ ...account, cleaningsCsvUrl: url.trim() });
    }
  };

  return (
    <div className="card">
      <h2>Cleaning cost <Hint>What the cleaner is paid, from your sheet — a cost, separate from the cleaning fee
        Hostaway charges the guest, which is revenue. In the sheet: File → Share →
        Publish to web → the Cleanings log tab, CSV. Once the URL is saved it re-reads itself
        whenever the Cleanings tab is opened and the last read is more than three hours old;
        this button is for the first pull and for “it should have updated by now”.</Hint></h2>
      <label>
        Published CSV URL
        <input value={url} onChange={e => setUrl(e.target.value)}
               placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?gid=…&single=true&output=csv" />
      </label>
      <div className="button-row">
        <button className="ghost" disabled={busy || !url.trim()} onClick={() => void run(false)}>
          {busy ? 'Reading…' : 'Preview'}
        </button>
        {preview && preview.matched.length > 0 && (
          <button disabled={busy} onClick={() => void run(true)}>
            Apply to {preview.matched.length} unit(s)
          </button>
        )}
      </div>
      {msg && <p className="note">{msg}</p>}
      {preview && (
        <>
          {preview.matched.length > 0 && (
            <table className="units">
              <thead><tr><th>Unit</th><th className="n">Cleaner paid</th></tr></thead>
              <tbody>
                {preview.matched.map(m => (
                  <tr key={m.id}><td>{m.name}</td><td className="n">${m.amount}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          {preview.unmatched.length > 0 && (
            <p className="banner warn">
              No unit matches these names in the sheet: {preview.unmatched.join(', ')}. They were
              skipped rather than guessed at.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Roles: which permissions each one holds.
 *
 * A grid, one row per permission and one column per role, because the
 * question asked of it is always a comparison — "does a manager see
 * revenue, and does ops?" — and a list of roles each with its own
 * checkboxes hides the other column. Admin's column is shown, filled and
 * locked, so it is plain what "everything" means.
 */
function RolesPanel({ roles, catalog, onSaved }: {
  roles: RoleDef[]; catalog: PermissionDef[]; onSaved: () => void;
}) {
  const [draft, setDraft] = useState<RoleDef[]>(roles);
  const [newName, setNewName] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  useEffect(() => setDraft(roles), [roles]);
  // One save at a time per panel: two ticks in quick succession must land
  // in the order they were made, each carrying the whole list.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const label = (perm: string) => catalog.find(c => c.key === perm)?.label.split(' — ')[0] ?? perm;

  /**
   * Every tick is saved the moment it is made. The old grid kept ticks in
   * the page until a small "save" under the column was clicked — below
   * fifteen rows it was off screen, and a role was created with nothing
   * in it while it looked ticked (found 2026-09-25).
   */
  const persist = (next: RoleDef, before: RoleDef, what: string) => {
    setDraft(d => d.map(r => r.key === next.key ? next : r));
    queue.current = queue.current.then(async () => {
      setSaving(next.key);
      const res = await saveRole({ key: next.key, name: next.name, permissions: next.permissions })
        .catch(e => ({ ok: false as const, message: String(e) }));
      setSaving(null);
      if (res.ok) setMsg({ ok: true, text: `${next.name}: ${what} — saved.` });
      else {
        setDraft(d => d.map(r => r.key === before.key ? before : r));
        setMsg({ ok: false, text: `${next.name}: not saved — ${res.message ?? 'try again'}.` });
      }
    });
  };
  const flip = (key: string, perm: string) => {
    const before = draft.find(r => r.key === key);
    if (!before) return;
    const on = before.permissions.includes(perm);
    const next = { ...before, permissions: on ? before.permissions.filter(p => p !== perm) : [...before.permissions, perm] };
    persist(next, before, `${on ? '−' : '+'} ${label(perm)}`);
  };
  const rename = (key: string) => {
    const r = draft.find(x => x.key === key);
    const o = roles.find(x => x.key === key);
    if (!r || !o || r.name.trim() === o.name || !r.name.trim()) return;
    persist({ ...r, name: r.name.trim() }, o, `renamed to ${r.name.trim()}`);
  };
  const add = async () => {
    if (!newName.trim()) return;
    const res = await saveRole({ name: newName.trim(), permissions: [] }).catch(e => ({ ok: false as const, message: String(e) }));
    setMsg(res.ok ? { ok: true, text: `${newName.trim()} created — tick what it may do; each tick saves itself.` }
                  : { ok: false, text: res.message ?? 'Could not create.' });
    if (res.ok) { setNewName(''); onSaved(); }
  };
  const remove = async (r: RoleDef) => {
    const res = await deleteRole(r.key).catch(e => ({ ok: false as const, message: String(e) }));
    setMsg(res.ok ? { ok: true, text: `${r.name} removed.` } : { ok: false, text: res.message ?? 'Could not remove.' });
    if (res.ok) onSaved();
  };

  return (
    <div className="card">
      <h2>Roles <Hint>What each role may see and do. Each tick saves itself at once, changes it for everyone who
        holds the role, and is recorded in the access log below. Revealing a password is logged every
        time, whoever does it.</Hint></h2>
      <div className="grid-scroll">
        <table className="units compact roles-grid">
          <thead>
            <tr><th>Permission</th>
              {draft.map(r => (
                <th key={r.key}>
                  {r.builtin ? r.name : <input value={r.name}
                    onChange={e => setDraft(d => d.map(x => x.key === r.key ? { ...x, name: e.target.value } : x))}
                    onBlur={() => rename(r.key)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />}
                  {saving === r.key && <div className="sub-n loading-dot">saving</div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {catalog.map(p => (
              <tr key={p.key}>
                <td>{p.label}</td>
                {draft.map(r => (
                  <td key={r.key} className="n">
                    <input type="checkbox" disabled={r.builtin}
                           checked={r.builtin || r.permissions.includes(p.key)}
                           onChange={() => flip(r.key, p.key)}
                           aria-label={`${r.name}: ${p.label}`} />
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <td className="note">Members with this role</td>
              {draft.map(r => <td key={r.key} className="n sub-n">{r.members ?? '—'}</td>)}
            </tr>
            <tr>
              <td></td>
              {draft.map(r => (
                <td key={r.key} className="n">
                  {r.builtin ? <span className="note">fixed</span>
                    : <button className="link tiny danger" onClick={() => void remove(r)}>remove</button>}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="row">
        <label>New role<input value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Accounting" /></label>
        <button className="secondary" disabled={!newName.trim()} onClick={() => void add()}>Create</button>
      </div>
      {msg && <p className={`banner ${msg.ok ? 'ok' : 'error'}`}>{msg.text}</p>}
    </div>
  );
}

/**
 * The daily file — the operations sheet — for the Operations tab.
 *
 * Its logs, not its Main tab: Main is redrawn on every refresh and keeps
 * the reservation id in cell notes, which a CSV cannot carry. The
 * Cleanings Log is the link above; these are the rest.
 */
function DailyFilePanel({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [sheetUrl, setSheetUrl] = useState(account.cleaningsSheetUrl ?? '');
  const [notes, setNotes] = useState(account.dailyNotesCsvUrl ?? '');
  const [insp, setInsp] = useState(account.dailyInspectionsCsvUrl ?? '');
  const [settings, setSettings] = useState(account.dailySettingsCsvUrl ?? '');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true); setMsg(null);
    const r = await saveSettings({
      cleaningsSheetUrl: sheetUrl, dailyNotesCsvUrl: notes,
      dailyInspectionsCsvUrl: insp, dailySettingsCsvUrl: settings
    }).catch(e => ({ ok: false, error: String(e) }));
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: 'Saved. The Operations tab reads them on its next load.' }
                : { ok: false, text: r.error ?? 'Could not save.' });
    if (r.ok) onSaved();
  };

  return (
    <div className="card">
      <h2>Daily file <Hint>The operations sheet. Kaizen now runs operations itself; these links are for the{' '}
        <b>one-time import</b> in Operations → Setup (roster, rates, rules, inspection and notes
        history) and for comparing against the sheet while in shadow mode. In the sheet: File →
        Share → Publish to web, pick the tab, choose CSV, and paste each link here. Guest-portal links are
        written as HYPERLINK formulas, so a published CSV carries the <Icon n="globe" /> label and never the
        link's access token. The Cleanings Log link is the one under <b>Cleaning cost</b>.</Hint></h2>
      <label>
        Link to open the sheet (the normal editing link)
        <input value={sheetUrl} onChange={e => setSheetUrl(e.target.value)}
               placeholder="https://docs.google.com/spreadsheets/d/…/edit" />
      </label>
      <label>
        Notes Log — published CSV
        <input value={notes} onChange={e => setNotes(e.target.value)}
               placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?gid=…&single=true&output=csv" />
      </label>
      <label>
        Inspection Log — published CSV
        <input value={insp} onChange={e => setInsp(e.target.value)}
               placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?gid=…&single=true&output=csv" />
      </label>
      <label>
        _Settings tab — published CSV <span className="sub-n">(optional: thresholds, roster and rate cards)</span>
        <input value={settings} onChange={e => setSettings(e.target.value)}
               placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?gid=…&single=true&output=csv" />
      </label>
      <p className="note">Without the _Settings tab <Hint>Without the _Settings tab the board judges inspections against the sheet's built-in
        defaults and says so on screen — the live values are edited in the sheet and may differ.</Hint></p>
      <div className="button-row">
        <button disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save links'}</button>
      </div>
      {msg && <p className={`banner ${msg.ok ? 'ok' : 'error'}`}>{msg.text}</p>}
    </div>
  );
}

/**
 * The OLD Data Repository's API — the source of the one-time import (§71).
 *
 * The Repository tab no longer reads it: records, structure and passwords
 * live in Kaizen. The link and key stay here only so the import script can
 * reach the old project; they are verified before they are stored,
 * encrypted, and never sent back to this page.
 */
function RepositoryPanel({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [apiUrl, setApiUrl] = useState(account.repoApiUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true); setMsg({ ok: true, text: 'Checking the link and key against the repository…' });
    const body: Record<string, unknown> = {};
    if (apiUrl.trim() !== (account.repoApiUrl ?? '') || apiKey.trim()) body.repoApiUrl = apiUrl;
    if (apiKey.trim()) body.repoApiKey = apiKey;
    const r = await saveSettings(body).catch(e => ({ ok: false, error: String(e) }));
    setBusy(false);
    if (r.ok) { setApiKey(''); onSaved(); }
    setMsg(r.ok ? { ok: true, text: 'Saved — the repository answered.' }
                : { ok: false, text: r.error ?? 'Could not save.' });
  };

  return (
    <div className="card">
      <h2>Data Repository — import source <Hint>The repository lives in Kaizen now: the <b>Repository</b> tab reads and edits Kaizen's own
        database, passwords are encrypted with Kaizen's key, and every reveal is logged under the
        person's name. Files stay in Drive, linked from each record.</Hint></h2>
      <p className="note">The old Apps Script link <Hint>The old Apps Script project is no longer read by any screen. Its API link and key below are
        kept only for the one-time import (<code>npm run import:repository</code>); they can be cleared
        once the import is confirmed.</Hint></p>
      <div className={`banner ${account.repoApiUrl && account.hasRepoKey ? 'ok' : 'warn'}`}>
        {account.repoApiUrl && account.hasRepoKey ? '● Import source set' : '○ No import source'}
      </div>
      <label>
        API link
        <input value={apiUrl} onChange={e => setApiUrl(e.target.value)}
               placeholder="https://script.google.com/macros/s/…/exec" />
      </label>
      <label>
        API key
        <input type="password" value={apiKey} onChange={e => setApiKey(e.target.value)}
               placeholder={account.hasRepoKey ? 'Stored — type to replace' : 'Not set yet'} />
      </label>
      <div className="button-row">
        <button disabled={busy} onClick={() => void save()}>{busy ? 'Checking…' : 'Save and verify'}</button>
      </div>
      {msg && <p className={`banner ${msg.ok ? 'ok' : 'error'}`}>{msg.text}</p>}
    </div>
  );
}

/**
 * Google Drive — where the Repository's files go (§72).
 *
 * One Google account, connected once: Kaizen uploads as it, into the
 * folders the repository already has. The client secret and the tokens
 * never reach this page; "connected" is asked of Google live.
 */
function DrivePanel() {
  const [st, setSt] = useState<DriveStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [root, setRoot] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(() => {
    const back = new URLSearchParams(location.search).get('drive');
    return back ? { ok: back === 'connected', text: back === 'connected' ? 'Google Drive connected.' : `Not connected: ${back}` } : null;
  });
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const r = await getDrive().catch(() => null);
    if (r && r.ok) {
      setSt(r); setClientId(c => c || r.clientId || '');
      setRoot(v => v ?? (r.guestRootId ? `https://drive.google.com/drive/folders/${r.guestRootId}` : ''));
    }
  };
  useEffect(() => {
    void load();
    // The word from Google is shown once; a reload must not repeat it.
    if (location.search.includes('drive=')) setParams({ drive: null }, { replace: true });
  }, []);

  const run = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    const r = await driveAction(body).catch(e => ({ ok: false as const, error: String(e) }));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: r.error ?? 'Failed.' }); return null; }
    if (done) setMsg({ ok: true, text: done });
    await load();
    return r;
  };
  const gb = (n: number) => n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : `${(n / 1e9).toFixed(1)} GB`;

  if (!st) return <div className="card"><h2>Google Drive</h2><p className="note loading-dot">Reading</p></div>;
  return (
    <div className="card">
      <h2>Google Drive — files <Hint>The Repository's files go to Drive, into each record's folder — the same folders the old
        repository built. Kaizen uploads as one Google account, connected here once.</Hint></h2>
      <div className={`banner ${st.connected && !st.problem ? 'ok' : 'warn'}`}>
        {st.connected && !st.problem
          ? <>● Connected as <b>{st.email}</b>{st.quota && <> · {gb(st.quota.usage)} used{st.quota.limit ? ` of ${gb(st.quota.limit)}` : ''}</>}</>
          : st.problem ? `▲ ${st.problem}` : '○ Not connected — uploads are off until it is'}
      </div>
      <details open={!st.clientId}>
        <summary>Set up the Google client (once)</summary>
        <ol className="note">
          <li>In <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer">Google Cloud</a>,
            with the company account: create a project (or pick one) and <b>Enable</b> the Google Drive API.</li>
          <li>Google Auth Platform → Branding / Audience: user type <b>Internal</b> (only the company's accounts).</li>
          <li>Clients → Create client → <b>Web application</b> → Authorized redirect URI:
            <br /><code>{st.redirectUri}</code></li>
          <li>Paste the client ID and secret below, save, then Connect with the account that owns the
            repository's Drive folder.</li>
        </ol>
        <label>Client ID
          <input value={clientId} onChange={e => setClientId(e.target.value)} placeholder="….apps.googleusercontent.com" />
        </label>
        <label>Client secret
          <input type="password" value={secret} onChange={e => setSecret(e.target.value)}
                 placeholder={st.hasSecret ? 'Stored — type to replace' : 'Not set yet'} />
        </label>
        <div className="button-row">
          <button disabled={busy || !clientId.trim()} onClick={() => void run({ action: 'client', clientId, clientSecret: secret }, 'Client saved.').then(r => { if (r) setSecret(''); })}>
            Save client</button>
        </div>
      </details>
      <div className="button-row">
        <button disabled={busy || !st.clientId || !st.hasSecret}
                onClick={() => void run({ action: 'connect' }, '').then(r => { if (r?.url) location.href = r.url; })}>
          {st.connected ? 'Reconnect Google Drive' : 'Connect Google Drive'}</button>
        {st.connected && <button className="secondary" disabled={busy}
                onClick={() => void run({ action: 'disconnect' }, 'Disconnected. Files already in Drive stay there.')}>Disconnect</button>}
      </div>
      <label>
        Guest documents folder — IDs and rental agreements, one folder per reservation (Operations)
        <input value={root ?? ''} onChange={e => setRoot(e.target.value)} placeholder="https://drive.google.com/drive/folders/…" />
      </label>
      <p className="note">How the daily file's folder is laid out <Hint>The daily file's folder: year → month → day → "Sep 24 &amp; Guest" → ID / Rental Agreement.
        Kaizen reads and files into the same folders, so nothing moves.</Hint></p>
      <div className="button-row">
        <button className="secondary" disabled={busy || root === null}
                onClick={() => void run({ action: 'guestRoot', folder: root }, 'Guest documents folder saved.')}>Save folder</button>
      </div>
      {msg && <p className={`banner ${msg.ok ? 'ok' : 'error'}`}>{msg.text}</p>}
    </div>
  );
}

/**
 * The AI keys (Gemini, Claude, Jina) and, below them, which AI answers each task (AiTasksPanel).
 *
 * Stored encrypted and never returned to the browser — the form can say
 * a key EXISTS, never what it is, which is the same rule the Hostaway
 * credential follows.
 */
function GeminiPanel({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [key, setKey] = useState('');
  const [jina, setJina] = useState('');
  const [claude, setClaude] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const save = async () => {
    setBusy(true); setMsg('');
    const r = await saveSettings({
      geminiApiKey: key || undefined, jinaApiKey: jina || undefined, claudeApiKey: claude || undefined });
    setBusy(false);
    setKey(''); setJina(''); setClaude('');
    setMsg(r.ok ? 'Saved.' : (r.error ?? 'Failed.'));
    if (r.ok) onSaved();
  };

  return (
    <div className="card">
      <h2>AI keys <Hint>This company's own keys. Which model each job uses, and in what order, is set in AI tasks below.
        Gemini: a free key from <code>aistudio.google.com/apikey</code> (busy at times on the free tier). Claude: a key from platform.claude.com
        with prepaid credits and auto-reload off — the credits are the most it can ever spend. Price advice is given only figures measured
        from your own account and never writes to Hostaway.</Hint></h2>
      <label>
        Gemini API key {account.hasGeminiKey && <span className="ok-tag">one is stored</span>}
        <input type="password" value={key} onChange={e => setKey(e.target.value)}
               placeholder={account.hasGeminiKey ? 'stored — type to replace' : 'AIza…'} />
      </label>
      <label>
        Claude API key {account.hasClaudeKey && <span className="ok-tag">one is stored</span>}
        <input type="password" value={claude} onChange={e => setClaude(e.target.value)}
               placeholder={account.hasClaudeKey ? 'stored — type to replace' : 'sk-ant-…'} />
      </label>
      <label>
        Jina reader key <span className="note">— optional</span>
        {account.hasJinaKey && <span className="ok-tag">one is stored</span>}
        <input type="password" value={jina} onChange={e => setJina(e.target.value)}
               placeholder={account.hasJinaKey ? 'stored — type to replace' : 'jina_…'} />
      </label>
      <p className="note">A fallback — not working now <Hint>Only a fallback, and currently not a working one. The public rating and the
        guest-facing price are read straight from the listing page first, with no key and no
        proxy — which is how the previous system did it. As last tested, Airbnb serves neither
        this deployment nor the reader anything but a shell, with or without a key. The code
        tries on every load and will start working the moment that changes; nothing else on a
        unit card depends on it.</Hint></p>
      <button onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      {msg && <p className="note">{msg}</p>}
    </div>
  );
}

/** BNBCalc (2026-12-19): the key for the sales pipeline's revenue estimates. Encrypted, never shown again. */
function BnbcalcPanel({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const save = async () => {
    setBusy(true); setMsg('');
    const r = await saveSettings({ bnbcalcApiKey: key || undefined });
    setBusy(false); setKey('');
    setMsg(r.ok ? 'Saved. The first estimate on a lead checks it.' : (r.error ?? 'Failed.'));
    if (r.ok) onSaved();
  };
  return (
    <div className="card">
      <h2>BNBCalc <Hint>The REST API key from bnbcalc.com → account settings (API). Sales & Growth → Pipeline uses it for a lead's
        co-hosting analysis: projected revenue, nightly rate, occupancy, comparables and a report link to show the owner. BNBCalc
        charges $0.20 per report created (failed calls are free); there is no monthly fee. Our management fee % is set in the
        Pipeline's Outreach settings.</Hint></h2>
      <label>
        API key {account.hasBnbcalcKey && <span className="ok-tag">one is stored</span>}
        <input type="password" value={key} onChange={e => setKey(e.target.value)}
               placeholder={account.hasBnbcalcKey ? 'stored — type to replace' : 'BNBCalc API key'} />
      </label>
      <button onClick={() => void save()} disabled={busy || !key.trim()}>{busy ? 'Saving…' : 'Save'}</button>
      {msg && <p className="note">{msg}</p>}
    </div>
  );
}

/**
 * Integrations (2026-11-15): the outside services this account connects, at a glance — Kaizen OS is built to be
 * sold to other hosts, so each company brings its own accounts and sets them here. A row jumps to its panel.
 */
function IntegrationsPanel({ account, panels }: { account: Account; panels: Record<string, React.ReactNode> }) {
  const [live, setLive] = useState<Pick<IntegrationFlags, 'slack' | 'drive' | 'guestAi'>>({});
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(location.search).get('int'));
  useEffect(() => {
    void getSlack().then(r => setLive(l => ({ ...l, slack: !!r.hasToken }))).catch(() => undefined);
    void getDrive().then(r => setLive(l => ({ ...l, drive: r.ok ? r.connected : false }))).catch(() => undefined);
    void getInboxSettings().then(r => setLive(l => ({ ...l, guestAi: r.ok ? r.live || r.ai.mode !== 'off' : false }))).catch(() => undefined);
  }, []);
  const toggle = (k: string) => { const v = open === k ? null : k; setOpen(v); setParams({ int: v ?? '' }, { replace: true }); };
  const list = integrations({ ...account, ...live });
  const on = list.filter(i => i.state === 'on').length;
  return (
    <div className="card int-card">
      <h2>Integrations <span className="note">{on} of {list.length} connected</span>
        <Hint>Each company connects its own accounts here — Hostaway, Stripe, Slack, Google, AI. Keys are checked when saved, stored encrypted
          and never shown again. Open a row to set it up.</Hint></h2>
      <ul className="int-list">
        {list.map(i => <li key={i.key} className={open === i.key ? 'open' : ''}>
          <button className="int-row" onClick={() => toggle(i.key)} disabled={i.state === 'later'} aria-expanded={open === i.key}>
            <span className={`int-dot ${i.state}`} aria-hidden />
            <span className="int-main"><b>{i.name}{i.required && <span className="note"> · required</span>}</b><span className="note">{i.does}</span></span>
            <span className={`int-state ${i.state}`}>{i.state === 'on' ? <><Icon n="check" /> Connected</> : i.state === 'later' ? 'Coming soon' : 'Not set'}</span>
            {i.state !== 'later' && <span className="int-chev" aria-hidden>{open === i.key ? '⌃' : '⌄'}</span>}
          </button>
          {open === i.key && panels[i.key] && <div className="int-body">{panels[i.key]}</div>}
        </li>)}
      </ul>
    </div>
  );
}

/**
 * Payments (owner, 2026-10-25): Stripe pays cleaners' and handymen's invoices
 * (Operations → Cleaners / Handymen → Payment). Live keys accepted 2026-11-23 for the guest portal; payouts refuse live
 * until they are switched on; the key is checked with Stripe before it is kept,
 * stored encrypted and never shown again.
 */
function StripePanel({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [key, setKey] = useState('');
  const [status, setStatus] = useState<StripeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const check = () => void getPayouts().then(r => setStatus(r.ok ? r.stripe : null)).catch(() => setStatus(null));
  useEffect(() => { if (account.hasStripeKey) check(); }, [account.hasStripeKey]);
  const save = async (body: Record<string, unknown>) => {
    setBusy(true); setMsg('');
    const r = await saveSettings(body);
    setBusy(false); setKey('');
    setMsg(r.ok ? 'Saved.' : (r.error ?? 'Failed.'));
    if (r.ok) { onSaved(); check(); }
  };
  return (
    <div className="card">
      <h2>Payments — Stripe <Hint>This company's own Stripe account. It takes the guests' payments in the guest portal (damage waiver, deposit hold,
        extras) and pays cleaners' and handymen's invoices through Stripe Connect. Paste a secret or restricted key from Stripe's dashboard → Developers →
        API keys. A live key (sk_live_… / rk_live_…) takes real guest payments; vendor payouts by Stripe stay off with a live key until they are
        switched on. Live and publishable keys must be the same mode. The key is checked with Stripe before it is kept, stored encrypted, and never shown again.</Hint></h2>
      <label>
        Secret key {account.hasStripeKey && <span className="ok-tag">one is stored</span>}
        <input type="password" value={key} onChange={e => setKey(e.target.value)} autoComplete="off"
               placeholder={account.hasStripeKey ? 'stored — type to replace' : 'sk_live_… or rk_live_…'} />
      </label>
      {status && <p className="note">{status.configured
        ? <>Stripe {status.mode === 'test' ? 'TEST mode' : 'LIVE mode'}{status.balance && ` · balance $${status.balance.available.toFixed(2)} available`}
            {status.problem && <span className="breach"> · {status.problem}</span>}</>
        : 'The stored key could not be read — paste it again.'}</p>}
      <div className="button-row">
        <button onClick={() => void save({ stripeSecretKey: key })} disabled={busy || !key.trim()}>{busy ? 'Checking…' : 'Save key'}</button>
        {account.hasStripeKey && <button className="secondary" disabled={busy} onClick={() => void save({ clearStripeKey: true })}>Remove key</button>}
      </div>
      {msg && <p className="note">{msg}</p>}
      {account.hasStripeKey && <StripeInPage account={account} onSaved={onSaved} />}
    </div>
  );
}

/**
 * Stripe inside the guest portal (2026-11-16): the publishable key (not a secret — shown as typed) and the web domains
 * Apple Pay may appear on. Apple wants each domain registered with Stripe; Google Pay works without, Stripe lists both.
 */
function StripeInPage({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [pk, setPk] = useState(account.stripePublishableKey ?? '');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<{ here?: string; domains?: StripeDomain[]; message?: string } | null>(null);
  const [other, setOther] = useState('');
  const load = () => void getStripeDomains().then(setList);
  useEffect(load, []);
  const savePk = async () => { setBusy(true); setMsg(''); const r = await saveSettings({ stripePublishableKey: pk }); setBusy(false); setMsg(r.ok ? 'Saved.' : (r.error ?? 'Failed.')); if (r.ok) onSaved(); };
  const add = async (d: string) => { setBusy(true); setMsg(''); const r = await addStripeDomain(d); setBusy(false); setMsg(r.ok ? `${d} registered.` : (r.message ?? 'Failed.')); if (r.ok) { setOther(''); load(); } };
  const here = list?.here;
  const has = (d?: string) => !!d && !!list?.domains?.some(x => x.domain === d);
  const word = (s: string | null) => s === 'active' ? '✓ active' : s ?? '—';
  return <>
    <h3 className="int-sub">Inside the guest portal <Hint>With the publishable key the guest pays and verifies their ID without leaving the portal (Stripe's
      Embedded Checkout and ID check, inside our page). Without it, Stripe's own pages open instead. Apple Pay shows only on domains registered here —
      register each domain the portal runs on (this one, and the website's subdomain once it exists). Google Pay needs nothing.</Hint></h3>
    <label>Publishable key {account.stripePublishableKey && <span className="ok-tag">saved</span>}
      <input value={pk} onChange={e => setPk(e.target.value)} autoComplete="off" spellCheck={false} placeholder="pk_live_…" />
    </label>
    <div className="button-row"><button onClick={() => void savePk()} disabled={busy || pk.trim() === (account.stripePublishableKey ?? '')}>Save publishable key</button></div>
    <p className="note">Wallet domains</p>
    {list?.message ? <p className="breach">{list.message}</p> : !list ? <p className="note">Loading…</p>
      : <ul className="int-domains">
        {(list.domains ?? []).map(d => <li key={d.domain}><b>{d.domain}</b><span className="note">Apple Pay {word(d.applePay)} · Google Pay {word(d.googlePay)}</span></li>)}
        {!list.domains?.length && <li className="note">None yet.</li>}
      </ul>}
    <div className="button-row">
      {here && !has(here) && <button disabled={busy} onClick={() => void add(here)}>Register {here}</button>}
      <input value={other} onChange={e => setOther(e.target.value)} placeholder="stay.example.com" aria-label="Another domain" />
      <button className="secondary" disabled={busy || !other.trim()} onClick={() => void add(other.trim())}>Register</button>
    </div>
    {msg && <p className="note">{msg}</p>}
    <StripeWebhook account={account} onSaved={onSaved} />
  </>;
}

/**
 * Guest payments into the books (2026-11-17): the page records a payment when the guest finishes; Stripe's webhook also
 * records the ones the page never saw (a closed tab) and every refund or captured deposit. The secret only checks that a
 * call really comes from Stripe — the payment itself is always re-read from Stripe.
 */
function StripeWebhook({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [w, setW] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const url = `${location.origin}/api/report-link?stripe-event`;
  const save = async (body: Record<string, unknown>) => { setBusy(true); setMsg(''); const r = await saveSettings(body); setBusy(false); setMsg(r.ok ? 'Saved.' : (r.error ?? 'Failed.')); if (r.ok) { setW(''); onSaved(); } };
  return <>
    <h3 className="int-sub">Payments into the books <Hint>In Stripe → Developers → Webhooks → Add endpoint: paste this address and pick the events
      checkout.session.completed, charge.captured and charge.refunded. Stripe then shows a signing secret (whsec_…) — paste it here. Without it, a
      payment is still recorded when the guest's page confirms it; refunds and captured deposits need the webhook.</Hint></h3>
    <p className="note">Endpoint <code>{url}</code> <button className="chip" onClick={() => void navigator.clipboard?.writeText(url)}>Copy</button></p>
    <label>Webhook signing secret {account.hasStripeWebhook && <span className="ok-tag">saved</span>}
      <input value={w} onChange={e => setW(e.target.value)} autoComplete="off" spellCheck={false} placeholder={account.hasStripeWebhook ? '•••••••• (saved)' : 'whsec_…'} />
    </label>
    <div className="button-row">
      <button onClick={() => void save({ stripeWebhookSecret: w })} disabled={busy || !w.trim()}>Save secret</button>
      {account.hasStripeWebhook && <button className="secondary" disabled={busy} onClick={() => void save({ clearStripeWebhook: true })}>Remove</button>}
    </div>
  </>;
}

/**
 * Who may use this account, and for what.
 *
 * Two levels. An **owner** sees everything. **Ops** records costs and
 * claims and nothing else — no revenue, no units, no settings, no
 * credentials.
 *
 * The list here is a convenience. The control is in the API middleware,
 * because every one of those screens is an endpoint reachable with a URL
 * and a valid session, and an access level that lives in a browser is
 * not an access level.
 */
function MembersPanel({ members, audit, user, roles, onSaved }: {
  members: Member[]; audit: MemberAudit[]; user: string; roles: RoleDef[]; onSaved: () => void;
}) {
  const [rows, setRows] = useState<Member[]>(members);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<string>('ops');
  const options = roles.length ? roles : [{ key: 'admin', name: 'Admin', permissions: ['*'], builtin: true }];
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => setRows(members), [members]);

  const me = user.trim().toLowerCase();
  const admins = rows.filter(r => r.role === 'admin').length;
  // Saving a list with no admin leaves an account nobody can administer,
  // and no screen left that could fix it.
  const noAdmin = rows.length > 0 && admins === 0;
  const wouldLockMeOut = rows.length > 0 &&
    !rows.some(r => r.email.toLowerCase() === me && r.role === 'admin');

  const save = async (next: Member[]) => {
    setBusy(true); setMsg('');
    const r = await saveSettings({ members: next });
    setBusy(false);
    setMsg(r.ok ? 'Saved.' : (r.error ?? 'Failed.'));
    if (r.ok) onSaved();
  };

  const add = () => {
    const e = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { setMsg('That is not an email address.'); return; }
    setRows(prev => [...prev.filter(r => r.email !== e), { email: e, role }]);
    setEmail('');
  };

  return (
    <div className="card">
      <h2>Who can sign in <Hint>Each person has one role, and each role is a set of permissions — defined in
        <strong> Roles</strong> below. <strong>Admin</strong> is fixed and sees everything. Hiding
        a tab is only the visible half: the API refuses every route the role does not include,
        because a tab that is merely not drawn is still an address anyone can type.</Hint></h2>

      <table className="units compact">
        <thead><tr><th>Email</th><th>Role</th><th></th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.email}>
              <td>
                {r.email}
                {r.email.toLowerCase() === me && <span className="note"> · you</span>}
                {/* Marked in plain sight. A protection nobody can see is
                    not a protection, it is a back door — and the person
                    it is kept from is exactly the one who needs to know. */}
                {r.is_primary && <span className="ok-tag">primary</span>}
              </td>
              <td>
                <select value={r.role} disabled={r.is_primary && r.email.toLowerCase() !== me}
                  onChange={e => setRows(prev => prev.map(x =>
                    x.email === r.email ? { ...x, role: e.target.value } : x))}>
                  {options.map(o => <option key={o.key} value={o.key}>{o.name}</option>)}
                </select>
              </td>
              <td>
                {r.is_primary && r.email.toLowerCase() !== me
                  ? <span className="note">cannot be removed</span>
                  : <button className="link danger"
                      onClick={() => setRows(prev => prev.filter(x => x.email !== r.email))}>remove</button>}
              </td>
            </tr>
          ))}
          <tr className="new-row">
            <td><input value={email} onChange={e => setEmail(e.target.value)}
                       placeholder="someone@example.com" /></td>
            <td>
              <select value={role} onChange={e => setRole(e.target.value)}>
                {options.map(o => <option key={o.key} value={o.key}>{o.name}</option>)}
              </select>
            </td>
            <td><button className="link" onClick={add} disabled={!email.trim()}>add</button></td>
          </tr>
        </tbody>
      </table>

      {rows.length === 0 && (
        <p className="note">
          Empty means anyone Cloudflare Access lets through gets full access. That is the right
          setting only while your Access policy itself names the people.
        </p>
      )}
      {noAdmin && <p className="banner error">An account needs at least one admin.</p>}
      {wouldLockMeOut && (
        <p className="banner error">
          You are {user}, and this list does not make you an admin. Saving it would take away
          your access to this screen, with nothing left to undo it from.
        </p>
      )}

      <button onClick={() => void save(rows)} disabled={busy || noAdmin || wouldLockMeOut}>
        {busy ? 'Saving…' : 'Save'}
      </button>
      {msg && <p className="note">{msg}</p>}

      {audit.length > 0 && (
        <details className="events">
          <summary>Recent access changes ({audit.length})</summary>
          <table className="units compact">
            <tbody>
              {audit.map((a, i) => (
                <tr key={i}>
                  <td className="note">{a.at.slice(0, 10)}</td>
                  <td>{a.actor.split('@')[0]}</td>
                  <td>{a.action.replace('_', ' ')}</td>
                  <td>{a.email}</td>
                  <td className="note">{a.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">
            Grants and removals alike. A trail that only recorded removals would be a weapon
            rather than a log.
          </p>
        </details>
      )}
    </div>
  );
}

/**
 * The bridge back to Apps Script.
 *
 * Airbnb serves Google's address space and refuses Cloudflare's — so the
 * scraper stays in Apps Script, where it already works, and posts what
 * it read to this app. It is not that Apps Script is more capable; it is
 * that the request leaves from somewhere Airbnb is willing to answer.
 */
function IngestPanel({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  const gen = async () => {
    setBusy(true);
    const r = await newIngestToken();
    setBusy(false);
    if (r.ok && r.ingestToken) { setToken(r.ingestToken); onSaved(); }
  };

  const origin = window.location.origin;

  return (
    <div className="card">
      <h2>Ratings from Apps Script <Hint>Airbnb answers Google's addresses and refuses Cloudflare's, so the scraper stays in the
        Apps Script project where it already works and posts its readings here. Rows are matched
        by unit name, the way the sheet already names them.</Hint></h2>

      <div className="button-row">
        <button onClick={() => void gen()} disabled={busy}>
          {busy ? 'Generating…' : account.hasIngestToken ? 'Generate a new token' : 'Generate a token'}
        </button>
        {account.hasIngestToken && !token && (
          <span className="note">
            A token exists. It is stored encrypted and cannot be shown again — generating a new
            one replaces it, and the old one stops working immediately.
          </span>
        )}
      </div>

      {token && (
        <>
          <p className="banner warn">
            Copy the token now. It is shown once and never again — what is stored is encrypted,
            so there is nothing to reveal later.
          </p>
          <label>
            Token
            <input readOnly value={token} onFocus={e => e.currentTarget.select()} />
          </label>
          <ol className="steps">
            <li>
              In the Apps Script project, add the file <code>Kaizen.gs</code> — it is in the
              price-monitor repository and reads the dashboard columns directly.
            </li>
            <li>
              Project Settings → <strong>Script properties</strong> → add two:
              <br /><code>KAIZEN_URL</code> = <code>{origin}/api/observations</code>
              <br /><code>KAIZEN_TOKEN</code> = the token above
              <br />
              <span className="note">
                Properties rather than constants in the file, so the token never lands in source
                control.
              </span>
            </li>
            <li>
              In Cloudflare: Access → Applications → add one for the path
              {' '}<code>/api/observations</code> with a <strong>Bypass</strong> policy. Access
              would otherwise answer a script with a login page. The endpoint checks the token
              itself, which is the stronger control for a machine client.
            </li>
            <li>
              Run <code>pushRatingsToKaizen</code> once by hand to authorise it and see the log,
              then <code>installKaizenTrigger</code> for a daily push.
            </li>
          </ol>
        </>
      )}
    </div>
  );
}

/**
 * The ratings feed.
 *
 * Apps Script scrapes where scraping works, writes a tab twice a day and
 * publishes it as CSV. This reads it. Nothing inbound means no Access
 * bypass and no token — and unlike a POST body, the sheet is something a
 * person can open when a number looks wrong.
 */
function FeedPanel({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [url, setUrl] = useState(account.feedCsvUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<FeedResult | null>(null);

  const pull = async () => {
    setBusy(true); setRes(null);
    const r = await pullFeed(url.trim()).catch(e => ({
      ok: false, rows: 0, written: 0, duplicates: 0, unmatched: [], problem: String(e)
    } as FeedResult));
    setBusy(false); setRes(r);
    if (r.ok) onSaved();
  };

  return (
    <div className="card">
      <h2>Ratings feed <Hint>In the Apps Script project run <code>installKaizenTriggers()</code> once: it writes a
        <code><Icon n="repeat" /> Kaizen Feed</code> tab and schedules it for 6am and 6pm. Publish that tab —
        File → Share → Publish to web → CSV — and paste the URL here. After that it refreshes
        itself; this button is for the first pull and for “it should have updated by now”.</Hint></h2>
      <label>
        Published CSV URL
        <input value={url} onChange={e => setUrl(e.target.value)}
               placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?gid=…&single=true&output=csv" />
      </label>
      <div className="button-row">
        <button onClick={() => void pull()} disabled={busy || !url.trim()}>
          {busy ? 'Reading…' : 'Pull now'}
        </button>
      </div>

      {res && !res.ok && <p className="banner error">{res.problem}</p>}
      {res?.ok && (
        <p className="note">
          {res.rows} row(s) read · <strong>{res.written} new</strong>
          {/* Re-reading an unchanged sheet is meant to write nothing. Saying
              so stops "0 new" looking like a failure. */}
          {res.duplicates > 0 && ` · ${res.duplicates} already had (re-reading the same sheet writes nothing)`}
          {res.unmatched.length > 0 && ` · no unit matches: ${res.unmatched.join(', ')}`}
        </p>
      )}
    </div>
  );
}

/**
 * Alerts, staged until somebody says otherwise.
 *
 * The whole path runs with sending switched off — recipients resolved,
 * message folded to GSM-7, segments counted, a row written saying what
 * WOULD have gone out. That is the only way to find a three-segment
 * message or an unparseable number without a phone proving it.
 */
function AlertsPanel({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [key, setKey] = useState('');
  const [from, setFrom] = useState(account.quoFrom ?? '');
  const [to, setTo] = useState((account.quoRecipients ?? []).join(', '));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [cron, setCron] = useState<CronResult | null>(null);

  // A live preview of the real thing: the same sanitiser and the same
  // segment counter the sender uses, so what is shown is what is billed.
  const sample = sanitize('CL1339: 12% booked, asking $237 vs $178 achieved, $5,451 open. Open Kaizen OS to price it.');
  const seg = segments(sample);

  const save = async (over: Record<string, unknown> = {}) => {
    setBusy(true); setMsg('');
    const r = await saveSettings({
      quoApiKey: key || undefined,
      quoFrom: from,
      quoRecipients: to.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean),
      ...over
    });
    setBusy(false); setKey('');
    setMsg(r.ok ? 'Saved.' : (r.error ?? 'Failed.'));
    if (r.ok) onSaved();
  };

  const run = async () => {
    setBusy(true); setCron(null);
    const r = await runCron().catch(e => ({ ok: false, error: String(e) } as CronResult));
    setBusy(false); setCron(r);
    onSaved();
  };

  return (
    <div className="card">
      <h2>Alerts <span className={account.quoLive ? 'ok-tag' : 'chan-tag'}>
        {account.quoLive ? 'sending' : 'staged'}</span> <Hint>One message when a listing goes red, one when it comes back. Never while it simply stays
        red — a channel that repeats itself daily is a channel people mute, and then the message
        that mattered arrives to nobody. A listing counts as red only when a price change could
        still recover real money, so this is a handful of units, not a digest.</Hint></h2>

      <div className="row">
        <label>QUO API key {account.hasQuoKey && <span className="ok-tag">stored</span>}
          <input type="password" value={key} onChange={e => setKey(e.target.value)}
                 placeholder={account.hasQuoKey ? 'stored — type to replace' : ''} />
        </label>
        <label>Send from
          <input value={from} onChange={e => setFrom(e.target.value)} placeholder="+1…" />
        </label>
      </div>
      <label>Send to
        <input value={to} onChange={e => setTo(e.target.value)} placeholder="+1…, +1…" />
      </label>

      <div className="preview">
        <div className="fact-k">What one looks like</div>
        <p className="mono">{sample}</p>
        <p className="note">
          {seg.used} characters · {seg.encoding} · <strong>{seg.count} segment
          {seg.count === 1 ? '' : 's'}</strong>. Curly quotes, dashes and emoji are folded to
          plain equivalents first: one character outside GSM-7 drops the segment from 160
          characters to 70 and triples the bill.
        </p>
      </div>

      <div className="button-row">
        <button onClick={() => void save()} disabled={busy}>Save</button>
        <button className="ghost" onClick={() => void run()} disabled={busy}>
          {busy ? 'Running…' : 'Run the check now'}
        </button>
        <label className="check">
          <input type="checkbox" checked={account.quoLive}
                 onChange={e => void save({ quoLive: e.target.checked })} />
          Actually send
        </label>
      </div>
      {!account.quoLive && (
        <p className="note">
          Staged. Everything runs and is logged; nothing leaves. Tick the box once the staged
          messages read the way you want them to.
        </p>
      )}
      {msg && <p className="note">{msg}</p>}

      {cron && (
        <div className={`disclaimer ${cron.ok ? 'good' : 'bad'}`}>
          {cron.ok ? (
            <>
              <strong>{cron.red} red · {cron.changed} changed</strong>
              <p className="note">
                Decisions closed: {cron.outcomes?.booked ?? 0} booked, {cron.outcomes?.expired ?? 0} expired,
                {' '}{cron.outcomes?.stillOpen ?? 0} still open of {cron.outcomes?.checked ?? 0} checked.
              </p>
              {(cron.alerts ?? []).map((a, i) => (
                <p key={i} className="mono">{a.unit} · {a.edge} · {a.outcome} · {a.segments} seg</p>
              ))}
              {cron.changed === 0 && <p className="note">Nothing changed since the last run, so nothing was sent.</p>}
            </>
          ) : <p>{cron.error}</p>}
        </div>
      )}
    </div>
  );
}
