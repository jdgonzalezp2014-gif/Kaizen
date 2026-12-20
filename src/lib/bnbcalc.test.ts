import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cohostBody, parseCohost } from './bnbcalc.ts';

test('body: address + rooms, guests by default, fee only when set', () => {
  const b = cohostBody({ address: '4521 Pecan Hollow Dr', city: 'Frisco', zip: '75034', beds: 4, baths: 3 }, 20);
  assert.deepEqual(b, { fullAddress: '4521 Pecan Hollow Dr, Frisco, TX 75034', bedrooms: 4, bathrooms: 3, accomodates: 10, cohostCommissionPercentage: 20 });
  assert.equal((cohostBody({ address: 'x', city: null, zip: null, beds: 3, baths: null }, null) as any).bathrooms, 2);
  assert.match((cohostBody({ address: null, city: 'Frisco', zip: null, beds: 3, baths: 2 }, null) as any).error, /address/);
  assert.match((cohostBody({ address: 'x', city: null, zip: null, beds: null, baths: 2 }, null) as any).error, /bedrooms/);
});

test('parse: the documented cohost shape', () => {
  const e = parseCohost({ success: true, data: {
    url: 'https://www.bnbcalc.com/analysis/example-property/000', ratePerNightUSD: 364.737, occupancyRatePercentage: 48,
    actualAnnualRevenue: { p25: 24180, p50: 36920, p75: 47350, average: 37640 },
    comparables: [{ name: 'Lake house', bedrooms: 4, annual_revenue_ltm: 52000, average_occupancy_rate_ltm: 55.5, average_daily_rate_ltm: 260, url: 'https://airbnb.com/rooms/1' }],
    yearOneRevenueUSD: 61193.9, yearOneCohostReturnUSD: 48955.1, yearOneCohostCommissionUSD: 12238.8 } }) as any;
  assert.equal(e.annual, 61194); assert.equal(e.monthly, 5099); assert.equal(e.adr, 364.74); assert.equal(e.ownerNet, 48955);
  assert.equal(e.comps.length, 1); assert.equal(e.low, 24180); assert.match(e.url, /bnbcalc\.com/);
});

test('parse: fallbacks and errors', () => {
  assert.equal((parseCohost({ data: { actualAnnualRevenue: { average: 36000 } } }) as any).monthly, 3000);
  assert.match((parseCohost({ success: false, message: 'Invalid API key' }) as any).error, /Invalid/);
  assert.match((parseCohost({ data: {} }) as any).error, /no revenue/);
  assert.equal((parseCohost({ data: { yearOneRevenueUSD: 1, url: 'https://evil.example/x' } }) as any).url, null);
});
