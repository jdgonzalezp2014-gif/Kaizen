/**
 * BNBCalc REST (Sales & Growth → Pipeline, 2026-12-19): one co-hosting analysis for an owner lead. Synchronous: the 201
 * carries the analysis. No AI steps asked for (each costs $0.10 and can take 90 s) — the plain report is $0.20.
 * Written from bnbcalc.com/rest-api/docs; not exercised against the live API yet.
 */
import { parseCohost, type CohostInput, type Estimate } from '../../src/lib/bnbcalc.ts';

const URL_COHOST = 'https://atlas.bnbcalc.com/v1/external/analysis/create/cohost';

const WHY: Record<number, string> = {
  400: 'BNBCalc could not use this address or these rooms.', 401: 'BNBCalc refused the API key (Settings → Integrations).',
  402: 'BNBCalc: the account has no active API subscription.', 404: 'BNBCalc found no data for this location.',
  429: 'BNBCalc is busy (rate limit) — try again in a minute.', 503: 'BNBCalc is temporarily unavailable — try again later.',
};

export async function cohostEstimate(apiKey: string, body: CohostInput): Promise<Estimate | { error: string }> {
  let res: Response;
  try {
    res = await fetch(URL_COHOST, {
      method: 'POST', headers: { 'x-bnbcalc-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
    });
  } catch (e) { return { error: `BNBCalc did not answer: ${e instanceof Error ? e.message : String(e)}` }; }
  const j = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (!res.ok) return { error: WHY[res.status] ?? `BNBCalc returned ${res.status}${j?.message ? `: ${String(j.message).slice(0, 160)}` : ''}` };
  return parseCohost(j);
}
