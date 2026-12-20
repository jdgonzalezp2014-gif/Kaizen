/**
 * /api/sales — Sales & Growth → Pipeline (src/lib/sales.ts). GET needs `sales`; POST (import, texts, touches, stages, the
 * agenda, outreach settings) needs `sales.edit` (roles.ts). The CSV is read here, not trusted from the browser's preview.
 *
 * A re-import never moves a lead backwards: a phone already in the pipeline keeps its stage, notes and history; only
 * fields it lacked are filled and Grok's score / reason are refreshed (a newer run knows more).
 *
 * Texts go by Quo from the sales number in `sales_settings` (its own line, apart from guests), with the account's Quo key
 * (Settings → Integrations). Staged until `live` is switched on — the whole path runs and is logged, nothing leaves.
 * A person presses send for every text or batch; the daily cap bounds a batch.
 */
import { db, type Env } from '../_lib/db.ts';
import type { SqlFn } from '../_lib/accounts.ts';
import { identify, unauthorised } from '../_lib/auth.ts';
import { decrypt } from '../_lib/crypto.ts';
import { numberId, quoThread, sendSms } from '../_lib/quo.ts';
import { cohostEstimate } from '../_lib/bnbcalc.ts';
import { cohostBody } from '../../src/lib/bnbcalc.ts';
import {
  addressKey, afterTouch, DEFAULT_INTRO_AGENT, DEFAULT_INTRO_OWNER, fillIntro, isOptOut, isStage, OUTCOMES, pickIntro, QUALIFY,
  readLeadsCsv, type Outcome, type Stage,
} from '../../src/lib/sales.ts';
import { todayIn } from '../../src/lib/dates.ts';

const ACCOUNT = 1;
const TZ = 'America/Chicago';   // the market is Texas: "today", the cap and the agenda are Central
const BATCH = 50;               // texts one request sends at most (the Worker's time), whatever the cap
const json = (b: unknown, status = 200) => Response.json(b, { status, headers: { 'Cache-Control': 'no-store' } });
const bad = (message: string, status = 400) => json({ ok: false, message }, status);
const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const str = (v: unknown, max = 300) => typeof v === 'string' ? v.trim().slice(0, max) || null : null;

interface Settings {
  quo_from: string | null; live: boolean; sender_name: string | null; intro_owner: string; intro_agent: string;
  showcase_url: string | null; booking_url: string | null; daily_cap: number; closers: string[]; cohost_pct: number | null;
}
async function settingsOf(sql: SqlFn): Promise<Settings> {
  const [s] = await sql`SELECT quo_from, live, sender_name, intro_owner, intro_agent, showcase_url, booking_url, daily_cap, closers,
      cohost_pct::float8 AS cohost_pct
    FROM sales_settings WHERE account_id = ${ACCOUNT}`;
  return {
    quo_from: s?.quo_from ?? null, live: !!s?.live, sender_name: s?.sender_name ?? null,
    intro_owner: s?.intro_owner || DEFAULT_INTRO_OWNER, intro_agent: s?.intro_agent || DEFAULT_INTRO_AGENT,
    showcase_url: s?.showcase_url ?? null, booking_url: s?.booking_url ?? null, daily_cap: s?.daily_cap ?? 50, closers: s?.closers ?? [],
    cohost_pct: s?.cohost_pct ?? null,
  };
}
async function quoKey(sql: SqlFn, env: Env): Promise<string | null> {
  const [a] = await sql`SELECT quo_api_key_enc FROM accounts WHERE id = ${ACCOUNT}`;
  return a?.quo_api_key_enc ? decrypt(a.quo_api_key_enc, env.ENCRYPTION_KEY) : null;
}
const introsToday = async (sql: SqlFn) => Number((await sql`SELECT count(*)::int AS n FROM sales_activities
  WHERE account_id = ${ACCOUNT} AND outcome = 'intro-sent' AND (at AT TIME ZONE ${TZ})::date = ${todayIn(TZ)}::date`)[0]?.n ?? 0);

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  if (!identify(request, env)) return unauthorised();
  const sql = db(env) as unknown as SqlFn;
  const q = new URL(request.url).searchParams;
  try {
    const id = q.get('lead');
    if (id != null) {
      if (!/^\d{1,18}$/.test(id)) return bad('Which lead?');
      const activities = await sql`SELECT id, kind, outcome, body, by_email, at FROM sales_activities
        WHERE account_id = ${ACCOUNT} AND lead_id = ${id} ORDER BY at DESC LIMIT 200`;
      let thread: unknown[] | null = null, threadError: string | null = null;
      if (q.get('thread') === '1') {
        const [l] = await sql`SELECT phone FROM sales_leads WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        const s = await settingsOf(sql);
        try {
          if (!l?.phone) throw new Error('No phone on this lead.');
          if (!s.quo_from) throw new Error('No sales number set in Outreach settings.');
          thread = await quoThread({ apiKey: await quoKey(sql, env), from: s.quo_from }, l.phone);
        } catch (e) { threadError = e instanceof Error ? e.message : String(e); }
      }
      return json({ ok: true, activities, thread, threadError });
    }
    const leads = await sql`SELECT id, stage, owner_name, phone, email, address, city, zip, property_type,
        beds::float8 AS beds, baths::float8 AS baths, listing_type, listing_kind, furnished, price_drops, contact_role, contact_company,
        asking::float8 AS asking, days_listed, listing_url, fit_score, fit_reason, est_monthly::float8 AS est_monthly, assigned_to,
        est_annual::float8 AS est_annual, est_adr::float8 AS est_adr, est_occupancy::float8 AS est_occupancy,
        est_owner_net::float8 AS est_owner_net, est_url, est_comps, est_at,
        to_char(next_at, 'YYYY-MM-DD') AS next_at, attempts, dnc, intro_sent_at, replied_at, qual, lost_reason, notes, import_id,
        stage_at, created_at
      FROM sales_leads WHERE account_id = ${ACCOUNT}
        AND (stage NOT IN ('won','lost') OR stage_at > now() - interval '120 days')
      ORDER BY next_at NULLS LAST, fit_score DESC NULLS LAST, id DESC LIMIT 3000`;
    const imports = await sql`SELECT id, source, label, rows_in, added, updated, skipped, created_by, created_at
      FROM sales_imports WHERE account_id = ${ACCOUNT} ORDER BY id DESC LIMIT 12`;
    const appointments = await sql`SELECT a.id, a.lead_id, a.kind, a.starts_at, a.minutes, a.with_who, a.location, a.status, a.notes,
        l.owner_name, l.phone, l.address, l.city
      FROM sales_appointments a JOIN sales_leads l ON l.id = a.lead_id
      WHERE a.account_id = ${ACCOUNT} AND a.starts_at > now() - interval '14 days' ORDER BY a.starts_at LIMIT 500`;
    const s = await settingsOf(sql);
    const [k] = await sql`SELECT quo_api_key_enc IS NOT NULL AS has, bnbcalc_api_key_enc IS NOT NULL AS bnb FROM accounts WHERE id = ${ACCOUNT}`;
    return json({ ok: true, today: todayIn(TZ), leads, imports, appointments, settings: s, hasQuoKey: !!k?.has, hasBnbcalc: !!k?.bnb,
      introsToday: await introsToday(sql) });
  } catch (e) { return bad(e instanceof Error ? e.message : String(e), 502); }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const who = identify(request, env);
  if (!who) return unauthorised();
  const sql = db(env) as unknown as SqlFn;
  const b = await request.json().catch(() => ({})) as Record<string, unknown>;
  const today = todayIn(TZ);
  const id = typeof b.id === 'number' || (typeof b.id === 'string' && /^\d+$/.test(b.id)) ? String(b.id) : null;
  const log = (lead: string | number, kind: string, body: string | null, outcome: string | null = null) =>
    sql`INSERT INTO sales_activities (account_id, lead_id, kind, outcome, body, by_email) VALUES (${ACCOUNT}, ${lead}, ${kind}, ${outcome}, ${body}, ${who.email})`;
  try {
    switch (b.action) {
      case 'import': {
        const text = typeof b.csv === 'string' ? b.csv : '';
        if (!text.trim()) return bad('The file is empty.');
        if (text.length > 5_000_000) return bad('The file is over 5 MB — split it in parts.');
        const { leads, skipped, unknown } = readLeadsCsv(text);
        if (!leads.length) return json({ ok: false, message: skipped[0]?.why ?? 'No rows to add.', skipped, unknown }, 400);
        const source = b.source === 'paste' ? 'paste' : 'csv';
        const label = str(b.label, 120);
        const [imp] = await sql`INSERT INTO sales_imports (account_id, source, label, rows_in, created_by)
          VALUES (${ACCOUNT}, ${source}, ${label}, ${leads.length + skipped.length}, ${who.email}) RETURNING id`;
        // Rows without a phone dedupe by address against what is already there.
        let already = new Set<string>();
        if (leads.some(l => !l.phone)) {
          const rows = await sql`SELECT address FROM sales_leads WHERE account_id = ${ACCOUNT} AND phone = '' AND address IS NOT NULL`;
          already = new Set(rows.map(r => addressKey(r.address)));
        }
        const fresh = leads.filter(l => l.phone || !already.has(addressKey(l.address)));
        const dupAddr = leads.length - fresh.length;
        const res = fresh.length ? await sql`
          INSERT INTO sales_leads (account_id, owner_name, phone, phone_raw, email, address, city, zip, property_type, beds, baths,
                                   listing_type, listing_kind, furnished, price_drops, contact_role, contact_company,
                                   asking, days_listed, listing_url, fit_score, fit_reason, notes, import_id, next_at)
          SELECT ${ACCOUNT}, r.owner_name, r.phone, r.phone_raw, r.email, r.address, r.city, r.zip, r.property_type, r.beds, r.baths,
                 r.listing_type, r.listing_kind, r.furnished, r.price_drops, r.contact_role, r.contact_company,
                 r.asking, r.days_listed, r.listing_url, r.fit_score, r.fit_reason, r.notes, ${imp.id}, ${today}::date
          FROM jsonb_to_recordset(${JSON.stringify(fresh)}::jsonb) AS r(owner_name text, phone text, phone_raw text, email text,
               address text, city text, zip text, property_type text, beds numeric, baths numeric, listing_type text, listing_kind text,
               furnished boolean, price_drops int, contact_role text, contact_company text, asking numeric,
               days_listed int, listing_url text, fit_score int, fit_reason text, notes text)
          ON CONFLICT (account_id, phone) WHERE phone <> '' DO UPDATE SET
            owner_name = COALESCE(sales_leads.owner_name, EXCLUDED.owner_name), email = COALESCE(sales_leads.email, EXCLUDED.email),
            address = COALESCE(sales_leads.address, EXCLUDED.address), city = COALESCE(sales_leads.city, EXCLUDED.city),
            zip = COALESCE(sales_leads.zip, EXCLUDED.zip), property_type = COALESCE(sales_leads.property_type, EXCLUDED.property_type),
            beds = COALESCE(sales_leads.beds, EXCLUDED.beds), baths = COALESCE(sales_leads.baths, EXCLUDED.baths),
            listing_type = COALESCE(EXCLUDED.listing_type, sales_leads.listing_type),
            listing_kind = COALESCE(EXCLUDED.listing_kind, sales_leads.listing_kind),
            furnished = COALESCE(EXCLUDED.furnished, sales_leads.furnished), price_drops = COALESCE(EXCLUDED.price_drops, sales_leads.price_drops),
            contact_role = COALESCE(sales_leads.contact_role, EXCLUDED.contact_role),
            contact_company = COALESCE(sales_leads.contact_company, EXCLUDED.contact_company),
            asking = COALESCE(EXCLUDED.asking, sales_leads.asking), days_listed = COALESCE(EXCLUDED.days_listed, sales_leads.days_listed),
            listing_url = COALESCE(EXCLUDED.listing_url, sales_leads.listing_url),
            fit_score = COALESCE(EXCLUDED.fit_score, sales_leads.fit_score), fit_reason = COALESCE(EXCLUDED.fit_reason, sales_leads.fit_reason),
            updated_at = now()
          RETURNING id, (xmax = 0) AS inserted` : [];
        const newIds = res.filter(r => r.inserted).map(r => Number(r.id));
        const added = newIds.length, updated = res.length - added;
        if (newIds.length) await sql`INSERT INTO sales_activities (account_id, lead_id, kind, body, by_email)
          SELECT ${ACCOUNT}, x, 'import', ${label ? `Imported: ${label}` : 'Imported'}, ${who.email} FROM unnest(${newIds}::bigint[]) AS x`;
        await sql`UPDATE sales_imports SET added = ${added}, updated = ${updated}, skipped = ${skipped.length + dupAddr} WHERE id = ${imp.id}`;
        return json({ ok: true, added, updated, skipped: [...skipped, ...(dupAddr ? [{ row: 0, why: `${dupAddr} address(es) already in the pipeline` }] : [])], unknown });
      }

      case 'settings': {
        const s = (b.settings ?? {}) as Record<string, unknown>;
        const cap = Math.max(1, Math.min(500, Math.round(Number(s.daily_cap) || 50)));
        const closers = Array.isArray(s.closers) ? s.closers.map(x => String(x).trim()).filter(Boolean).slice(0, 20) : [];
        const url = (v: unknown) => { const u = str(v, 500); return u && /^https?:\/\//i.test(u) ? u : null; };
        const pct = Number(s.cohost_pct);
        const fee = s.cohost_pct === '' || s.cohost_pct == null || !Number.isFinite(pct) || pct <= 0 || pct >= 100 ? null : pct;
        await sql`INSERT INTO sales_settings (account_id, quo_from, live, sender_name, intro_owner, intro_agent, showcase_url, booking_url,
                    daily_cap, closers, cohost_pct, updated_by, updated_at)
          VALUES (${ACCOUNT}, ${str(s.quo_from, 40)}, ${s.live === true}, ${str(s.sender_name, 60)}, ${str(s.intro_owner, 640)}, ${str(s.intro_agent, 640)},
                  ${url(s.showcase_url)}, ${url(s.booking_url)}, ${cap}, ${closers}, ${fee}, ${who.email}, now())
          ON CONFLICT (account_id) DO UPDATE SET quo_from = EXCLUDED.quo_from, live = EXCLUDED.live, sender_name = EXCLUDED.sender_name,
            intro_owner = EXCLUDED.intro_owner, intro_agent = EXCLUDED.intro_agent, showcase_url = EXCLUDED.showcase_url,
            booking_url = EXCLUDED.booking_url, daily_cap = EXCLUDED.daily_cap, closers = EXCLUDED.closers, cohost_pct = EXCLUDED.cohost_pct,
            updated_by = EXCLUDED.updated_by, updated_at = now()`;
        return json({ ok: true });
      }

      case 'intro': {
        // The first text, to one lead (id) or a batch (ids). A person confirms the batch was checked against Do Not Call.
        if (b.dncChecked !== true) return bad('Confirm the numbers were checked against the Do Not Call list.');
        const ids = (id ? [id] : Array.isArray(b.ids) ? b.ids.map(String).filter(x => /^\d+$/.test(x)) : []);
        if (!ids.length) return bad('Which leads?');
        const s = await settingsOf(sql);
        const key = await quoKey(sql, env);
        if (s.live && (!key || !s.quo_from)) return bad('Texts are live but Quo has no key or no sales number — see Outreach settings.');
        const room = s.live ? Math.max(0, s.daily_cap - await introsToday(sql)) : BATCH;
        if (!room) return bad(`Today's cap of ${s.daily_cap} first texts is reached. More tomorrow.`);
        const leads = await sql`SELECT id, stage, attempts, owner_name, phone, address, city, days_listed, contact_role FROM sales_leads
          WHERE account_id = ${ACCOUNT} AND id = ANY(${ids}::bigint[]) AND phone <> '' AND NOT dnc AND intro_sent_at IS NULL
            AND stage IN ('new', 'contacting', 'nurture')
          ORDER BY fit_score DESC NULLS LAST LIMIT ${Math.min(room, BATCH)}`;
        const out = { sent: 0, staged: 0, failed: 0, details: [] as string[] };
        for (const l of leads) {
          const text = fillIntro(pickIntro(l.contact_role, s.intro_owner, s.intro_agent), l, { sender: s.sender_name, showcase_url: s.showcase_url, booking_url: s.booking_url });
          const r = await sendSms({ apiKey: key, from: s.quo_from, recipients: [l.phone], live: s.live }, text);
          out[r.outcome]++;
          await log(l.id, 'sms', r.outcome === 'failed' ? `${r.body}\n— ${r.detail}` : r.body, `intro-${r.outcome}`);
          if (r.outcome === 'failed') { out.details.push(`${l.owner_name ?? l.phone}: ${r.detail}`); continue; }
          if (r.outcome === 'staged') continue;      // staged = a rehearsal: the lead stays as it was
          const t = afterTouch({ stage: l.stage as Stage, attempts: l.attempts }, 'no-answer', today);
          await sql`UPDATE sales_leads SET intro_sent_at = now(), attempts = ${t.attempts}, next_at = ${t.next_at},
              stage = ${t.stage === 'nurture' ? 'contacting' : t.stage}, stage_at = CASE WHEN stage = 'new' THEN now() ELSE stage_at END, updated_at = now()
            WHERE account_id = ${ACCOUNT} AND id = ${l.id}`;
        }
        return json({ ok: true, live: s.live, skipped: ids.length - leads.length, ...out });
      }

      case 'sms': {
        const body = str(b.body, 640);
        if (!id || !body) return bad('Write the text first.');
        const [l] = await sql`SELECT phone, dnc FROM sales_leads WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        if (!l?.phone) return bad('This lead has no phone.');
        if (l.dnc) return bad('This owner is marked Do not contact.');
        const s = await settingsOf(sql);
        const r = await sendSms({ apiKey: await quoKey(sql, env), from: s.quo_from, recipients: [l.phone], live: s.live }, body);
        await log(id, 'sms', r.outcome === 'failed' ? `${r.body}\n— ${r.detail}` : r.body, `text-${r.outcome}`);
        await sql`UPDATE sales_leads SET updated_at = now() WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        return r.outcome === 'failed' ? bad(r.detail, 502) : json({ ok: true, outcome: r.outcome });
      }

      case 'replies': {
        // Who answered the first text: their Quo thread, for leads texted in the last 3 weeks that have not answered yet.
        const s = await settingsOf(sql);
        const key = await quoKey(sql, env);
        if (!key || !s.quo_from) return bad('Quo needs its key (Settings → Integrations) and a sales number (Outreach settings).');
        const pn = await numberId(key, s.quo_from);
        if (!pn) return bad('The sales number is not one of this Quo account\'s numbers.');
        const leads = await sql`SELECT id, stage, phone FROM sales_leads WHERE account_id = ${ACCOUNT} AND intro_sent_at > now() - interval '21 days'
          AND replied_at IS NULL AND phone <> '' ORDER BY intro_sent_at DESC LIMIT 60`;
        let replied = 0, optedOut = 0;
        for (const l of leads) {
          const msgs = await quoThread({ apiKey: key, from: pn }, l.phone).catch(() => []);
          const first = msgs.find(m => m.incoming);
          if (!first) continue;
          replied++;
          const stop = msgs.some(m => m.incoming && isOptOut(m.body));
          if (stop) optedOut++;
          await sql`UPDATE sales_leads SET replied_at = ${first.at}, attempts = 0, next_at = ${stop ? null : today}::date, dnc = dnc OR ${stop},
              updated_at = now() WHERE account_id = ${ACCOUNT} AND id = ${l.id}`;
          await log(l.id, 'sms', msgs.filter(m => m.incoming).map(m => m.body).join('\n').slice(0, 2000), stop ? 'opted-out' : 'replied');
        }
        return json({ ok: true, checked: leads.length, replied, optedOut });
      }

      case 'touch': {
        if (!id) return bad('Which lead?');
        const kind = ['call', 'sms', 'email'].includes(String(b.kind)) ? String(b.kind) : 'call';
        const outcome = OUTCOMES.some(o => o.key === b.outcome) ? b.outcome as Outcome : null;
        if (!outcome) return bad('What happened?');
        const [lead] = await sql`SELECT stage, attempts, dnc FROM sales_leads WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        if (!lead) return bad('That lead is gone.', 404);
        if (lead.dnc) return bad('This owner is marked Do not contact.');
        const r = afterTouch({ stage: lead.stage as Stage, attempts: lead.attempts }, outcome, today, isDay(b.callbackOn) ? b.callbackOn : null);
        await sql`UPDATE sales_leads SET attempts = ${r.attempts}, next_at = ${r.next_at}, stage = ${r.stage},
            lost_reason = COALESCE(${r.lost_reason ?? null}, lost_reason),
            stage_at = CASE WHEN stage <> ${r.stage} THEN now() ELSE stage_at END, updated_at = now()
          WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        await log(id, outcome === 'voicemail' ? 'voicemail' : kind, str(b.body, 4000), outcome);
        if (r.stage !== lead.stage) await log(id, 'stage', `${lead.stage} → ${r.stage}`);
        return json({ ok: true, ...r });
      }

      case 'move': {
        if (!id || !isStage(b.stage)) return bad('Which lead, to which stage?');
        const stage = b.stage;
        const reason = str(b.lostReason, 200);
        if (stage === 'lost' && !reason) return bad('Why was it lost? Pick a reason — the reasons are how the pitch improves.');
        const next = isDay(b.nextAt) ? b.nextAt : stage === 'won' || stage === 'lost' ? null : undefined;
        const [prev] = await sql`SELECT stage FROM sales_leads WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        if (!prev) return bad('That lead is gone.', 404);
        await sql`UPDATE sales_leads SET stage = ${stage}, stage_at = now(), updated_at = now(),
            lost_reason = ${stage === 'lost' ? reason : null},
            next_at = CASE WHEN ${next === undefined} THEN next_at ELSE ${next ?? null}::date END,
            attempts = CASE WHEN ${stage} IN ('qualified','proposal','walkthrough','contract') THEN 0 ELSE attempts END
          WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        await log(id, 'stage', `${prev.stage} → ${stage}${reason ? ` (${reason})` : ''}`);
        return json({ ok: true });
      }

      case 'book': {
        // An appointment: a call, or the walkthrough at the property. Central time, as the closer lives it.
        if (!id) return bad('Which lead?');
        const kind = b.kind === 'visit' ? 'visit' : 'call';
        if (!isDay(b.date) || typeof b.time !== 'string' || !/^\d{2}:\d{2}$/.test(b.time)) return bad('Pick a day and a time.');
        const minutes = Math.max(10, Math.min(240, Math.round(Number(b.minutes) || (kind === 'visit' ? 60 : 30))));
        const [l] = await sql`SELECT stage, address, city FROM sales_leads WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        if (!l) return bad('That lead is gone.', 404);
        const location = str(b.location, 300) ?? (kind === 'visit' ? [l.address, l.city].filter(Boolean).join(', ') || null : null);
        const [a] = await sql`INSERT INTO sales_appointments (account_id, lead_id, kind, starts_at, minutes, with_who, location, notes, created_by)
          VALUES (${ACCOUNT}, ${id}, ${kind}, (${`${b.date} ${b.time}`}::timestamp AT TIME ZONE ${TZ}), ${minutes}, ${str(b.with, 120)},
                  ${location}, ${str(b.notes, 2000)}, ${who.email}) RETURNING id`;
        // Booking moves the lead forward, never back: a visit → Walkthrough, a call → at least Qualified.
        const order: Stage[] = ['new', 'contacting', 'qualified', 'proposal', 'walkthrough', 'contract', 'won'];
        const target: Stage = kind === 'visit' ? 'walkthrough' : 'qualified';
        const forward = order.indexOf(l.stage) < order.indexOf(target) || l.stage === 'nurture' || l.stage === 'lost';
        await sql`UPDATE sales_leads SET next_at = ${b.date}::date, attempts = 0, updated_at = now(),
            stage = CASE WHEN ${forward} THEN ${target} ELSE stage END, stage_at = CASE WHEN ${forward} THEN now() ELSE stage_at END
          WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        await log(id, 'appointment', `${kind === 'visit' ? 'Walkthrough' : 'Call'} booked ${b.date} ${b.time}${str(b.with, 120) ? ` with ${str(b.with, 120)}` : ''}`);
        if (forward) await log(id, 'stage', `${l.stage} → ${target}`);
        return json({ ok: true, id: a.id });
      }

      case 'appt': {
        const apptId = typeof b.apptId === 'number' || (typeof b.apptId === 'string' && /^\d+$/.test(b.apptId)) ? String(b.apptId) : null;
        const status = ['scheduled', 'done', 'no-show', 'cancelled'].includes(String(b.status)) ? String(b.status) : null;
        if (!apptId || !status) return bad('Which appointment, and what happened?');
        const [a] = await sql`UPDATE sales_appointments SET status = ${status}, notes = COALESCE(${str(b.notes, 2000)}, notes)
          WHERE account_id = ${ACCOUNT} AND id = ${apptId} RETURNING lead_id, kind`;
        if (!a) return bad('That appointment is gone.', 404);
        await log(a.lead_id, 'appointment', `${a.kind === 'visit' ? 'Walkthrough' : 'Call'}: ${status}`);
        if (status === 'no-show') await sql`UPDATE sales_leads SET next_at = ${today}::date WHERE account_id = ${ACCOUNT} AND id = ${a.lead_id}`;
        return json({ ok: true });
      }

      case 'estimate': {
        // BNBCalc co-hosting analysis for the lead: the proposal's number. $0.20 a report — a person presses for it.
        if (!id) return bad('Which lead?');
        const [a] = await sql`SELECT bnbcalc_api_key_enc FROM accounts WHERE id = ${ACCOUNT}`;
        if (!a?.bnbcalc_api_key_enc) return bad('Add the BNBCalc API key in Settings → Integrations first.');
        const [l] = await sql`SELECT address, city, zip, beds::float8 AS beds, baths::float8 AS baths FROM sales_leads WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        if (!l) return bad('That lead is gone.', 404);
        const s = await settingsOf(sql);
        const body = cohostBody(l, s.cohost_pct, Number(b.guests) || null);
        if ('error' in body) return bad(body.error);
        const e = await cohostEstimate(await decrypt(a.bnbcalc_api_key_enc, env.ENCRYPTION_KEY), body);
        if ('error' in e) return bad(e.error, 502);
        await sql`UPDATE sales_leads SET est_monthly = ${e.monthly}, est_annual = ${e.annual}, est_adr = ${e.adr}, est_occupancy = ${e.occupancy},
            est_owner_net = ${e.ownerNet}, est_url = ${e.url}, est_comps = ${JSON.stringify(e.comps)}::jsonb, est_at = now(), updated_at = now()
          WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        await log(id, 'note', `BNBCalc estimate: $${e.annual.toLocaleString('en-US')}/yr ($${e.monthly.toLocaleString('en-US')}/mo)`
          + `${e.adr ? `, $${Math.round(e.adr)}/night` : ''}${e.occupancy ? `, ${Math.round(e.occupancy)}% occupied` : ''}${e.url ? ` — ${e.url}` : ''}`);
        return json({ ok: true, estimate: e });
      }

      case 'qual': {
        if (!id) return bad('Which lead?');
        const raw = (b.qual ?? {}) as Record<string, unknown>;
        const qual: Record<string, string> = {};
        for (const k of QUALIFY) { const v = raw[k.key]; if (typeof v === 'string' && k.options.includes(v)) qual[k.key] = v; }
        await sql`UPDATE sales_leads SET qual = ${JSON.stringify(qual)}::jsonb, updated_at = now() WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        return json({ ok: true });
      }

      case 'note': {
        const body = str(b.body, 4000);
        if (!id || !body) return bad('Write the note first.');
        await log(id, 'note', body);
        await sql`UPDATE sales_leads SET updated_at = now() WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        return json({ ok: true });
      }

      case 'update': {
        if (!id) return bad('Which lead?');
        const f = (b.fields ?? {}) as Record<string, unknown>;
        const s = (k: string, max = 300) => typeof f[k] === 'string' ? (f[k] as string).trim().slice(0, max) || null : undefined;
        const n = (k: string) => f[k] === null || f[k] === '' ? null : f[k] !== undefined && Number.isFinite(Number(f[k])) ? Number(f[k]) : undefined;
        const next = f.next_at === null || f.next_at === '' ? null : isDay(f.next_at) ? f.next_at : undefined;
        const v = {
          owner_name: s('owner_name'), email: s('email'), est_monthly: n('est_monthly'), assigned_to: s('assigned_to'), notes: s('notes', 4000),
          dnc: typeof f.dnc === 'boolean' ? f.dnc : undefined,
        };
        // One statement; a field left out (undefined) keeps its value.
        const keep = (x: unknown) => x === undefined;
        await sql`UPDATE sales_leads SET
            owner_name = CASE WHEN ${keep(v.owner_name)} THEN owner_name ELSE ${v.owner_name ?? null} END,
            email = CASE WHEN ${keep(v.email)} THEN email ELSE ${v.email ?? null} END,
            est_monthly = CASE WHEN ${keep(v.est_monthly)} THEN est_monthly ELSE ${v.est_monthly ?? null}::numeric END,
            assigned_to = CASE WHEN ${keep(v.assigned_to)} THEN assigned_to ELSE ${v.assigned_to ?? null} END,
            notes = CASE WHEN ${keep(v.notes)} THEN notes ELSE ${v.notes ?? null} END,
            dnc = CASE WHEN ${keep(v.dnc)} THEN dnc ELSE ${v.dnc ?? false} END,
            next_at = CASE WHEN ${keep(next)} THEN next_at ELSE ${next ?? null}::date END,
            updated_at = now()
          WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        return json({ ok: true });
      }

      case 'remove': {
        if (!id) return bad('Which lead?');
        await sql`DELETE FROM sales_leads WHERE account_id = ${ACCOUNT} AND id = ${id}`;
        return json({ ok: true });
      }
      default: return bad('Unknown action.');
    }
  } catch (e) { return bad(e instanceof Error ? e.message : String(e), 502); }
};
