/**
 * POST /api/slack-cron — the reservations reminder (§99) and the tasks'
 * check-in / check-out (§107) on a clock.
 *
 * Called hourly by the scheduler (.github/workflows/slack-cron.yml) with
 * the ingest token, or by a signed-in admin. Sends each reminder (morning,
 * afternoon) once a day, at or after its New York hour: the hour is the
 * earliest it goes, and `slack_sent` makes a second run that day silent.
 * Outside Cloudflare Access (SELF_AUTHENTICATING) — the token is the check.
 */
import { syncTeamDriveAccess } from '../_lib/clean-access.ts';
import { db, type Env } from '../_lib/db.ts';
import { getAccount, getCredentials, accessOf, type SqlFn } from '../_lib/accounts.ts';
import { syncUnits } from '../_lib/sync.ts';
import { identify } from '../_lib/auth.ts';
import { decrypt } from '../_lib/crypto.ts';
import { can } from '../_lib/roles.ts';
import { postTo, slackApi, slackSetup } from '../_lib/slack.ts';
import { digestFacts } from '../_lib/slack-digest.ts';
import { eventsOf, DEFAULT_DIGEST, teamTz, checkinsDigest, dmTarget, esc, localNow, sweepDue, toolButton } from '../../src/lib/slack.ts';
import { sweepDay } from '../_lib/slack-sweep.ts';
import { remindCleaners } from '../_lib/crew-slack.ts';
import { tellScheduleChanges } from '../_lib/crew-changes.ts';
import { handymenDay } from '../_lib/vendor-slack.ts';
import { postCleanDay } from '../_lib/clean-slack.ts';
import { dueCrewChanges, dueCrewReminders } from '../../src/lib/crew-slack.ts';
import { todayIn } from '../../src/lib/dates.ts';
import { loadOps, pushHostNotes, reconcileRecent, recordCleanings } from '../_lib/ops.ts';
import { pullAll } from '../_lib/hostaway-tasks.ts';
import { watchCalendars } from '../_lib/calendar-watch.ts';
import { runDue } from '../_lib/guest-outbox.ts';
import { draftPass, takeEvent, watchPass } from '../_lib/guest-events.ts';
import { verifyHook } from '../_lib/guest-link.ts';
import { sweepCharges } from '../_lib/upsell-charge.ts';
import { sweepHolds } from '../_lib/hold-lapse.ts';
import { recordPayment } from '../_lib/guest-pay.ts';
import { sweepDeposits } from '../_lib/deposit-hold.ts';
import { sweepPetFees } from '../_lib/pet-fee-auto.ts';
import { syncCleaningCosts } from '../_lib/field-costs.ts';


export const onRequestPost: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  const sql = db(env) as unknown as SqlFn;
  // Hostaway's webhook (Guest Services → Inbox, 2026-11-16): a guest wrote, a booking was made. It cannot send the
  // ingest header, so it carries its own secret — `?k=` or the basic-auth password (guest-link.ts `hookSecret`) — and
  // can do nothing but report an event, which is then re-read from Hostaway. Same door as the clock: already outside Access.
  const here = new URL(request.url);
  if (here.searchParams.get('job') === 'guest-event') {
    const basic = /^Basic (.+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
    let pass: string | null = null;
    try { pass = basic ? atob(basic).split(':').slice(1).join(':') : null; } catch { pass = null; }
    if (!(await verifyHook(env.ENCRYPTION_KEY, here.searchParams.get('k') ?? pass))) return Response.json({ ok: false, error: 'unauthenticated' }, { status: 403 });
    try { return Response.json(await takeEvent(sql, env, await request.json().catch(() => null), here.origin, p => waitUntil(p))); }
    catch (e) { return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
  }
  const who = identify(request, env);
  if (who) {
    if (!can((await accessOf(sql, who)).permissions, 'settings')) return Response.json({ ok: false, error: 'forbidden' }, { status: 403 });
  } else {
    const [a] = await sql`SELECT ingest_token_enc FROM accounts WHERE id = 1` as { ingest_token_enc: string | null }[];
    const expected = a?.ingest_token_enc ? await decrypt(a.ingest_token_enc, env.ENCRYPTION_KEY) : null;
    if (!expected || (request.headers.get('X-Kaizen-Ingest') ?? '') !== expected) {
      return Response.json({ ok: false, error: 'unauthenticated' }, { status: 403 });
    }
  }
  // §169: the calendar log's hourly look — its own call from the scheduler (27 calendar reads would not fit
  // beside the rest of a tick under the 50-subrequest cap). Same door as the clock: already bypassed in Access.
  if (new URL(request.url).searchParams.get('job') === 'calendar') {
    try { return Response.json({ ok: true, calendar: await watchCalendars(sql, await getCredentials(sql, env.ENCRYPTION_KEY)) }); }
    catch (e) { return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
  }
  // Upsell charges (§178, 2026-11-19): a paid Stripe page nobody reported (no webhook yet) — its own call from the clock.
  // Same call: deposit holds past Stripe's 7 days, re-read so a lapse is seen (hold-lapse.ts, 2026-12-24); deposits placed
  // when they protect the check-out and let go after it (deposit-hold.ts).
  if (new URL(request.url).searchParams.get('job') === 'charges') {
    try { return Response.json({ ok: true, charges: await sweepCharges(sql, env.ENCRYPTION_KEY), holds: await sweepHolds(sql, env.ENCRYPTION_KEY, recordPayment),
      deposits: await sweepDeposits(sql, env.ENCRYPTION_KEY) }); }
    catch (e) { return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
  }
  // Pet fee, never lost (2026-12-06): an Airbnb booking with a pet gets its Resolution Center case opened (pet-fee-auto.ts); once an hour.
  if (new URL(request.url).searchParams.get('job') === 'petfees') {
    try { return Response.json({ ok: true, petfees: await sweepPetFees(sql, env.ENCRYPTION_KEY) }); }
    catch (e) { return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
  }
  // Guest Services → Inbox (2026-11-16): the guests' scheduled and automatic messages — a call of its own from the clock
  // (clock/index.ts), so a busy Slack tick can never delay a guest's message, nor the other way round.
  if (new URL(request.url).searchParams.get('job') === 'messages') {
    // …and, in the same call, the look at the guests still waiting for an answer (guest-events.ts): one failing never stops the other.
    try {
      const messages = await runDue(sql, env);
      const watch = await watchPass(sql, env, here.origin).catch(e => ({ error: e instanceof Error ? e.message : String(e) }));
      // A guest message whose draft the webhook did not finish (2026-11-23): one per pass — a draft is ~15 subrequests.
      const drafts = await draftPass(sql, env).catch(e => ({ error: e instanceof Error ? e.message : String(e) }));
      return Response.json({ ok: true, messages, watch, drafts });
    }
    catch (e) { return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
  }
  // 2026-10-15: a tick may make 50 subrequests (Cloudflare's free plan; every query and call counts). The 8 AM and 3 PM
  // ticks ran Host Notes + Hostaway's tasks + the reminders in one and died at 50, leaving the cleans' thread claimed.
  // So: one heavy job per tick — the reminders first; the housekeeping below runs only on a tick that sent nothing.
  const s = await slackSetup(sql, env.ENCRYPTION_KEY);
  if (!s.token) return Response.json({ ok: true, sent: [], skipped: 'slack not set up' });
  const out: string[] = [];

  // §107's tasks check-in / check-out went (owner, 2026-11-23: noise nobody read at 11:55 PM).

  // §134: each cleaner's cleans in their own channel — today's in the morning, tomorrow's in the evening.
  {
    const now = localNow(teamTz(s.config));
    const due = dueCrewReminders(now, s.config.crewChannels);
    if (due.length && Object.keys(s.config.cleaners ?? {}).length) {
      const claim = async (key: string) => (await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${key}) ON CONFLICT DO NOTHING RETURNING key`).length > 0;
      const release = async (key: string) => { await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${key}`; };
      // One pass per reminder and day: the board (Hostaway) is read once, not every 5 minutes of the
      // window; a cleaner with no cleans gets nothing. A failure frees the pass to try again next run.
      for (const d of due) {
        const pass = `crewpass:${d.kind}:${d.day}`;
        const done = `crewdone:${d.kind}:${d.day}`;
        // A pass with no "done" 10 minutes on is a run Cloudflare killed (50 subrequests) — no catch runs then,
        // so it never freed itself. Let this run take over; each cleaner's own key still keeps it to one message.
        await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${pass} AND sent_at < now() - interval '10 minutes'
                    AND NOT EXISTS (SELECT 1 FROM slack_sent WHERE account_id = 1 AND key = ${done})`;
        if (!(await claim(pass))) continue;
        try {
          const r = await remindCleaners(sql, s, await getCredentials(sql, env.ENCRYPTION_KEY), d.kind, d.day, claim, release);
          out.push(...r.sent);
          if (r.failed) await release(pass); else await claim(done);
        } catch (e) {
          await release(pass);
          out.push(`crew ${d.kind} failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }

  // Owner, 2026-10-27: each handyman with a channel gets how many jobs they have, once each morning from 8 (team time).
  {
    const now = localNow(teamTz(s.config));
    if (now.hm >= '08:00' && Object.keys(s.config.handymen ?? {}).length) {
      try { out.push(...await handymenDay(sql, s, env.ENCRYPTION_KEY, now.day, new URL(request.url).origin)); }
      catch (e) { out.push(`handymen failed: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }

  // The reservations reminder (§99, §102), New York hours.
  // §109: in the team's zone (Central by default), like the check-out.
  const TZ = teamTz(s.config);
  const today = todayIn(TZ);
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const nudged = await nudgeOverdue(sql, s, hour, today);
  // Owner, 2026-10-14: the day's summary first, then the cleans' thread — so the digest runs before it.
  // Owner, 2026-11-23: one message a day, at the morning hour — only today's check-ins not completed (checkinsDigest).
  // The 3 PM "Before tomorrow" went. Nothing to check = nothing posted, and the day still counts as done.
  let digestRan = false;   // it reads the board: the cleans' thread then waits for the next tick (50 subrequests)
  if (s.config.channels?.reservations) {
    const at = s.config.digest?.morning === undefined ? DEFAULT_DIGEST.morning : s.config.digest.morning;
    const key = `digest:morning:${today}`;
    if (at != null && hour >= at && hour < 15
        && (await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${key}) ON CONFLICT DO NOTHING RETURNING key`).length) {
      digestRan = true;
      try {
        const m = checkinsDigest(await digestFacts(sql, await getCredentials(sql, env.ENCRYPTION_KEY), env.ENCRYPTION_KEY), s.config.appUrl);
        if (m.count) {
          const r = await postTo(s, 'reservations', m);
          if (!r?.ok) await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${key}`;
          else out.push(`check-ins ${m.count}`);
        }
      } catch (e) {
        await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${key}`;
        out.push(`check-ins failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  // §136: the cleans' daily thread, posted by the clock at the morning reminder's hour (the owner: it should
  // be automatic), listing the day's cleans; photos and ✅ done then fill it in. Once a day; a failure retries.
  if (eventsOf(s.config).cleanThread && s.config.channels?.reservations) {
    const now = localNow(teamTz(s.config));
    const from = String(s.config.digest?.morning ?? DEFAULT_DIGEST.morning).padStart(2, '0') + ':00';
    // The summary first (owner, 2026-10-14): while the morning one is still to go out, the thread waits — an hour at most.
    const summaryOut = s.config.digest?.morning === null ||
      (await sql`SELECT 1 FROM slack_sent WHERE account_id = 1 AND key = ${`digest:morning:${today}`}`).length > 0;
    const waitUntilHm = String(Number(from.slice(0, 2)) + 1).padStart(2, '0') + ':00';
    // Never in the tick that just sent something (the summary): the next one, five minutes on, has its own 50.
    if (!out.length && !nudged && !digestRan && now.hm >= from && now.hm < '20:00' && (summaryOut || now.hm >= waitUntilHm)) {
      const day = todayIn('America/New_York');          // the board's day
      const key = `cleanday:${day}`;
      // 2026-10-15: the 8 AM run claimed the day and no thread came (Concord had a clean). A claim with no
      // day's message 10 minutes on is a run that died or found nothing — let this run try again.
      await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${key} AND sent_at < now() - interval '10 minutes'
                  AND NOT EXISTS (SELECT 1 FROM clean_slack_posts WHERE account_id = 1 AND key = ${`day:${day}`} AND ts IS NOT NULL)`;
      const claimed = await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${key}) ON CONFLICT DO NOTHING RETURNING key`;
      if (claimed.length) {
        try {
          const n = await postCleanDay(sql, s, await getCredentials(sql, env.ENCRYPTION_KEY), day);
          // No cleans read is not "sent": the board may have come back empty for a moment.
          if (!n) await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${key}`;
          out.push(`cleans thread ${day}: ${n} cleans`);
        }
        catch (e) {
          await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${key}`;
          out.push(`cleans thread failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }
  if (out.length || nudged || digestRan) return Response.json({ ok: true, sent: out, nudged, hour, housekeeping: 'next tick' });

  // The Host Notes on the clock: /api/cron was meant to push them, but nothing calls it (it sits behind
  // Access), so only stays someone edited got their note. Once an hour, not every 5-minute tick: the board
  // reads Hostaway, and a reservation whose block is what was last pushed is not even asked about.
  // Isolated: it must never cost the reminders. A failed pass frees the hour to try again next tick.
  let notes: unknown = null;
  const notesKey = `hostnotes:${new Date().toISOString().slice(0, 13)}`;
  if ((await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${notesKey}) ON CONFLICT DO NOTHING RETURNING key`).length) {
    try {
      const creds = await getCredentials(sql, env.ENCRYPTION_KEY);
      const ops = await loadOps(sql, creds);
      if (ops.mode === 'live') {
        // The cleanings record and the recent past against Hostaway, on the same hour — /api/cron was their only
        // caller, so a booking cancelled after check-in once its checkout had passed was never held for a person
        // (owner, 2026-10-16: four were found voided). Before the notes: a failure here frees the hour too.
        await recordCleanings(sql, ops);
        const reconciled = await reconcileRecent(sql, creds, ops.today);
        notes = { notes: await pushHostNotes(sql, creds, ops), reconciled };
        // §137's "kept in step nightly" lived only in /api/cron, which nothing calls: from 2026-10-24 to 11-23 no clean
        // reached Costs unless an extra was approved (found building Analytics). Hourly here, after the record; its
        // own catch — a cost sync that fails must not free the hour for the notes.
        try { (notes as Record<string, unknown>).costs = await syncCleaningCosts(sql, 'Kaizen (clock)'); }
        catch (e) { (notes as Record<string, unknown>).costs = { error: e instanceof Error ? e.message : String(e) }; }
      } else notes = 'shadow';
    } catch (e) {
      await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${notesKey}`;
      notes = { error: e instanceof Error ? e.message : String(e) };
    }
  }

  // §175: changes to each cleaner's schedule, in their channel — every quarter hour of the day, on a tick
  // with no Host Notes pass (both read the board). It is that tick's heavy job: the rest waits for the next one.
  const quarter = new Date(Math.floor(Date.now() / 9e5) * 9e5).toISOString().slice(0, 16);
  if (notes === null && dueCrewChanges(localNow(teamTz(s.config)), s.config.crewChannels)
      && (await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${`crewchanges:${quarter}`}) ON CONFLICT DO NOTHING RETURNING key`).length) {
    try { return Response.json({ ok: true, sent: out, nudged, hour, changes: await tellScheduleChanges(sql, s, env.ENCRYPTION_KEY) }); }
    catch (e) {
      await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${`crewchanges:${quarter}`}`;
      return Response.json({ ok: true, sent: out, nudged, hour, changes: { error: e instanceof Error ? e.message : String(e) } });
    }
  }

  // Owner, 2026-11-23: the night's sweep — Kaizen's own messages of the day go, one summary of the day stays
  // (slack-sweep.ts). From 23:30 team time, on quiet ticks, until a pass finds nothing left.
  const sweepFor = sweepDue(localNow(teamTz(s.config)));
  if (notes === null && sweepFor && !(await sql`SELECT 1 FROM slack_sent WHERE account_id = 1 AND key = ${`sweepdone:${sweepFor}`}`).length) {
    try {
      const r = await sweepDay(sql, s, sweepFor, teamTz(s.config), 38, env.ENCRYPTION_KEY);
      if (!r.left) await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${`sweepdone:${sweepFor}`}) ON CONFLICT DO NOTHING`;
      return Response.json({ ok: true, sent: out, nudged, hour, sweep: { day: sweepFor, ...r } });
    } catch (e) {
      return Response.json({ ok: true, sent: out, nudged, hour, sweep: { day: sweepFor, error: e instanceof Error ? e.message : String(e) } });
    }
  }

  // §166: tasks written in Hostaway reach Kaizen — and every open screen's bell — within a tick, not only when someone
  // opens a to-do list. pullAll keeps its own two-minute pace and switch (off = nothing); a failure never costs the rest.
  let tasks: unknown = null;
  try { tasks = await pullAll(sql, await getCredentials(sql, env.ENCRYPTION_KEY), false, undefined, env.ENCRYPTION_KEY); }
  catch (e) { tasks = { error: e instanceof Error ? e.message : String(e) }; }

  // Owner, 2026-10-14: Kaizen's Drive folders to the whole team — once a day, so a new member gets them too.
  // Not in the hour's Host Notes tick either: it waits for the next quiet one.
  const driveKey = `drivesync:${new Date().toISOString().slice(0, 10)}`;
  if (notes === null && (await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${driveKey}) ON CONFLICT DO NOTHING RETURNING key`).length) {
    try { await syncTeamDriveAccess(sql, env.ENCRYPTION_KEY); }
    catch { await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${driveKey}`; }
  }

  // A listing new to Hostaway reached `units` only when someone pressed Sync listings or the board saw a
  // stay for it — two new apartments with no stays yet never got inspections or cleanings set up (owner,
  // 2026-10-26: P2-4217, P2-4222, last sync 10-12). Once a day on a quiet tick: one calendar call per listing.
  const unitsKey = `unitsync:${new Date().toISOString().slice(0, 10)}`;
  if (notes === null && (await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${unitsKey}) ON CONFLICT DO NOTHING RETURNING key`).length) {
    try { await syncUnits(await getCredentials(sql, env.ENCRYPTION_KEY), sql, (await getAccount(sql))?.offlineAfterDays ?? 45); }
    catch { await sql`DELETE FROM slack_sent WHERE account_id = 1 AND key = ${unitsKey}`; }
  }

  return Response.json({ ok: true, sent: out, nudged, hour, notes, tasks });
};

/**
 * Overdue work, to its owner (§100): once a day at the morning hour, each
 * person with overdue tasks gets them in a direct message — in test mode,
 * all to the tester, saying whose they were.
 */
async function nudgeOverdue(sql: SqlFn, s: Awaited<ReturnType<typeof slackSetup>>, hour: number, today: string): Promise<number> {
  const at = s.config.digest?.morning === undefined ? DEFAULT_DIGEST.morning : s.config.digest.morning;
  if (at == null || hour < at || !s.token) return 0;
  const claimed = await sql`INSERT INTO slack_sent (account_id, key) VALUES (1, ${`overdue:${today}`}) ON CONFLICT DO NOTHING RETURNING key`;
  if (!claimed.length) return 0;
  const rows = await sql`SELECT assignee_user_id, assignee, title, due_on::text AS due_on FROM todos
                          WHERE account_id = 1 AND deleted_at IS NULL AND parent_id IS NULL AND assignee_user_id IS NOT NULL
                            AND status NOT IN ('completed', 'cancelled') AND due_on < ${today}::date
                          ORDER BY due_on` as { assignee_user_id: number; assignee: string; title: string; due_on: string }[];
  const byOwner = new Map<number, typeof rows>();
  for (const r of rows) byOwner.set(r.assignee_user_id, [...(byOwner.get(r.assignee_user_id) ?? []), r]);
  let n = 0;
  for (const [owner, list] of byOwner) {
    const target = dmTarget(s.config, owner);
    if (!target) continue;
    // Owner, 2026-11-23: the minimum on top — how many, and ↗ to them; the list in the thread.
    const head = `${target.standIn ? `Test — would go to *${esc(list[0]!.assignee)}* · ` : ''}*${list.length} overdue task${list.length === 1 ? '' : 's'}*`;
    const r = await slackApi<{ ts?: string; channel?: string }>(s.token, 'chat.postMessage', { channel: target.to, text: `${list.length} overdue task${list.length === 1 ? '' : 's'}`,
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: head }, ...(s.config.appUrl ? { accessory: toolButton(`${s.config.appUrl}/?tab=operations&view=todos`) } : {}) }] });
    if (r.ok && r.ts) await slackApi(s.token, 'chat.postMessage', { channel: r.channel ?? target.to, thread_ts: r.ts,
      text: list.map(t => `• ${t.title} · was due ${t.due_on}`).join('\n'),
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: list.slice(0, 40).map(t => `• ${esc(t.title)} · was due ${t.due_on}`).join('\n') } }] }).catch(() => null);
    if (r.ok) n++;
  }
  return n;
}
