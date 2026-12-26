/**
 * One sentence for what a commission plan pays, for the partner portal and the partner page. The
 * engine (`@fb/engine`) decides the actual amounts. Refferq's own rate rules (partner-group rates,
 * default commission rules) were removed in step 2.1: nothing applied them any more.
 */

/** What a commission plan pays, in one sentence for the partner portal (the engine's plan, COM-1..20). */
export function planHeadline(
  plan: {
    type: 'CPA' | 'REVSHARE' | 'HYBRID' | 'CPL' | 'CPC' | 'FORMULA';
    cpaCents: number | null;
    revSharePercent: string | null;
    revShareScope: 'FIRST_PURCHASE' | 'ALL_PURCHASES' | null;
    cplCents?: number | null;
    cpcCents?: number | null;
    caps?: unknown;
    formula?: unknown;
    highWaterMark?: boolean;
  },
  currencySymbol = '$',
): string {
  const amount = (cents: number | null | undefined) =>
    cents ? `${currencySymbol}${(cents / 100).toFixed(2)}` : null;
  const cpa = amount(plan.cpaCents);
  const percent = plan.revSharePercent ? `${Number(Number(plan.revSharePercent).toFixed(2))}%` : null;
  const share = percent
    ? plan.revShareScope === 'ALL_PURCHASES'
      ? `${percent} of every challenge your traders buy`
      : `${percent} of each new trader's first challenge purchase`
    : null;
  // COM-19: losses are made good before more RevShare is paid
  const peak = plan.highWaterMark ? ', on net revenue above its previous high' : '';
  const caps = capsText(plan.caps);
  if (plan.type === 'CPA' && cpa) return `Earn ${cpa} for each new trader who buys a challenge`;
  if (plan.type === 'REVSHARE' && share) return `Earn ${share}${peak}`;
  if (plan.type === 'HYBRID' && cpa && share) return `Earn ${cpa} per new buying trader plus ${share}${peak}`;
  const cpl = amount(plan.cplCents);
  if (plan.type === 'CPL' && cpl)
    return `Earn ${cpl} for each new trader who signs up through your link${caps}`;
  const cpc = amount(plan.cpcCents);
  if (plan.type === 'CPC' && cpc) return `Earn ${cpc} for each unique click on your links${caps}`;
  if (plan.type === 'FORMULA') {
    const quarter = (plan.formula as { period?: string } | null)?.period === 'QUARTER';
    return `Earn commission worked out from your results each ${quarter ? 'quarter' : 'month'} (your own deal)`;
  }
  return 'Earn commission on the challenges your traders buy';
}

/** " (up to 100 a day, 1000 a month)" for CPL and CPC caps. */
function capsText(caps: unknown): string {
  const c = (caps ?? {}) as { perDay?: number; perMonth?: number };
  const parts = [c.perDay && `${c.perDay} a day`, c.perMonth && `${c.perMonth} a month`].filter(Boolean);
  return parts.length ? ` (up to ${parts.join(', ')})` : '';
}
