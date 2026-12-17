/**
 * Team adjustments to what a guest owes, one item at a time (owner, 2026-12-17: "the charges go one by one, the total and the
 * breakdown, edit each item or remove it"). An adjustment is keyed by stay + item (`waiver`, `deposit`, `pet`, a check-in extra)
 * and holds the amount the team set; 0 = removed (waived). It is the single truth every door reads: the guest's check-in bill
 * (`bill()`), the pet-fee sweep (never re-opens or re-prices what a person set) and the team's breakdown. Pure.
 */
export type Adjust = Record<string, number>;

/** Items that live once per stay — the check-in bill's lines and the pet fee. A team charge for anything else is edited on its own row. */
export const ADJUSTABLE = ['waiver', 'deposit', 'pet', 'early-checkin', 'late-checkout', 'mid-clean', 'parking', 'welcome'] as const;
export const adjustable = (item: string | null | undefined): boolean => !!item && (ADJUSTABLE as readonly string[]).includes(item === 'pets' ? 'pet' : item);
/** `pets` (older rows) and `pet` are one item. */
export const itemKey = (item: string) => item === 'pets' ? 'pet' : item;

export const MAX_ITEM = 5000;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** An amount the team may set: $0 (remove) up to $5,000, in cents. Null when it is not one. */
export function cleanAmount(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v.replace(/[$,\s]/g, '')) : Number(v);
  return Number.isFinite(n) && n >= 0 && n <= MAX_ITEM ? r2(n) : null;
}

export interface AdjLine { label: string; amount: number; item?: string | null; kind?: string; note?: string }

/**
 * The lines after the team's adjustments: an edited item takes its amount (`was` keeps the rule's), a removed one is left out
 * and listed in `removed` (the team's breakdown shows it struck; the guest never sees it).
 */
export function adjustLines<L extends AdjLine>(lines: L[], adj: Adjust | null | undefined): { lines: (L & { was?: number })[]; removed: L[] } {
  if (!adj || !Object.keys(adj).length) return { lines, removed: [] };
  const out: (L & { was?: number })[] = [], removed: L[] = [];
  for (const l of lines) {
    const a = l.item ? adj[itemKey(l.item)] : undefined;
    if (a == null) out.push(l);
    else if (a <= 0) removed.push(l);
    else out.push(Math.abs(a - l.amount) < 0.005 ? l : { ...l, amount: a, was: l.amount });
  }
  return { lines: out, removed };
}

/** Removed by the team (an adjustment of $0). */
export const waived = (adj: Adjust | null | undefined, item: string) => adj?.[itemKey(item)] === 0;
/** The amount the team set for an item, or the rule's when none. */
export const adjusted = (adj: Adjust | null | undefined, item: string, rule: number) => adj?.[itemKey(item)] ?? rule;

/** Several lines' total. */
export const totalOf = (lines: { amount: number }[]) => r2(lines.reduce((t, l) => t + l.amount, 0));
