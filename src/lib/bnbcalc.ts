/**
 * BNBCalc co-hosting analysis (Sales & Growth → Pipeline, 2026-12-19). Pure: the request body for one lead and the parts
 * of the answer we keep. Written from BNBCalc's REST docs (bnbcalc.com/rest-api/docs, POST
 * /v1/external/analysis/create/cohost) — the docs' example uses placeholder numbers, so field names are what we trust,
 * not values. Not exercised against the live API yet.
 */
export interface CohostInput {
  fullAddress: string; bedrooms: number; bathrooms: number; accomodates: number;   // sic: BNBCalc spells it "accomodates"
  cohostCommissionPercentage?: number;
}

/** A lead → BNBCalc's body, or why it cannot be estimated yet. Guests default to 2 a bedroom (+2 for the living room). */
export function cohostBody(l: { address: string | null; city: string | null; zip: string | null; beds: number | null; baths: number | null },
  pct: number | null, guests?: number | null): CohostInput | { error: string } {
  const addr = [l.address, l.city, l.zip ? `TX ${l.zip}` : 'TX'].filter(Boolean).join(', ');
  if (!l.address) return { error: 'The lead needs an address.' };
  if (!l.beds || l.beds <= 0) return { error: 'The lead needs its bedrooms.' };
  const body: CohostInput = {
    fullAddress: addr, bedrooms: l.beds, bathrooms: l.baths && l.baths > 0 ? l.baths : Math.max(1, Math.round(l.beds / 2)),
    accomodates: guests && guests > 0 ? Math.round(guests) : Math.round(l.beds * 2 + 2),
  };
  if (pct != null && pct > 0 && pct < 100) body.cohostCommissionPercentage = pct;
  return body;
}

export interface Comp { name: string; bedrooms: number | null; revenue: number | null; occupancy: number | null; adr: number | null; url: string | null }
export interface Estimate {
  annual: number; monthly: number; adr: number | null; occupancy: number | null; ownerNet: number | null; commission: number | null;
  url: string | null; comps: Comp[]; low: number | null; high: number | null; warnings: string[];
}

const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const r2 = (v: number | null) => v == null ? null : Math.round(v * 100) / 100;

/** BNBCalc's { success, data } → what the lead keeps. Year-one revenue first; the market's average as the fallback. */
export function parseCohost(j: unknown): Estimate | { error: string } {
  const root = (j ?? {}) as { success?: boolean; data?: Record<string, any>; warnings?: unknown; message?: string; error?: string };
  const d = root.data;
  if (!d || typeof d !== 'object') return { error: root.message || root.error || 'BNBCalc returned no analysis.' };
  const annual = n(d.yearOneRevenueUSD) ?? n(d.actualAnnualRevenue?.average) ?? n(d.actualAnnualRevenue?.p50);
  if (annual == null) return { error: 'BNBCalc returned no revenue for this address.' };
  const comps: Comp[] = (Array.isArray(d.comparables) ? d.comparables : []).slice(0, 5).map((c: Record<string, any>) => ({
    name: String(c.name ?? 'Listing').slice(0, 80), bedrooms: n(c.bedrooms), revenue: r2(n(c.annual_revenue_ltm)),
    occupancy: r2(n(c.average_occupancy_rate_ltm)), adr: r2(n(c.average_daily_rate_ltm)),
    url: typeof c.url === 'string' && /^https?:\/\//.test(c.url) ? c.url : null,
  }));
  const warn = [...(Array.isArray(root.warnings) ? root.warnings : []), ...(Array.isArray(d.warnings) ? d.warnings : [])].map(String);
  return {
    annual: Math.round(annual), monthly: Math.round(annual / 12), adr: r2(n(d.ratePerNightUSD)), occupancy: r2(n(d.occupancyRatePercentage)),
    ownerNet: n(d.yearOneCohostReturnUSD) == null ? null : Math.round(d.yearOneCohostReturnUSD),
    commission: n(d.yearOneCohostCommissionUSD) == null ? null : Math.round(d.yearOneCohostCommissionUSD),
    url: typeof d.url === 'string' && /^https:\/\/(www\.)?bnbcalc\.com\//.test(d.url) ? d.url : null,
    comps, low: n(d.actualAnnualRevenue?.p25), high: n(d.actualAnnualRevenue?.p75), warnings: warn,
  };
}
