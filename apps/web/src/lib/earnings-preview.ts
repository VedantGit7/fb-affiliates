/**
 * "If a trader buys this challenge, you earn this much" (SPEC BEY-1): the engine's preview
 * (`@fb/engine` earnings) for every challenge on sale, for a partner, in the words of the portal.
 */
import type { PrismaClient } from '@fb/db';
import {
  clickEarning,
  type Earning,
  earningContext,
  fxRate,
  leadEarning,
  readMilestones,
  readQualification,
  type SampleSale,
  saleEarning,
  splitShare,
} from '@fb/engine';
import { msg } from '@fb/i18n';
import { planHeadline } from '@/lib/commission-rate';

/** At most this many challenges in the table; the calculator takes any */
const MAX_PRODUCTS = 60;

/**
 * Why a sale pays nothing, or less than the plan's headline, for the partner. The engine's own
 * reasons are written for staff (amounts in cents, rule names), so each becomes one of these.
 */
const REASONS: [RegExp, string][] = [
  [/unreadable|could not/, msg('Your plan needs a check by your manager')],
  [/^partner KPI|condition (not )?met/, msg('You have not reached a target your plan asks for yet')],
  [/days after the click/, msg('The first purchase came too long after the click')],
  [/blocked for the programme/, msg('The programme takes no traders from this country')],
  [/no plan assigned/, msg('You have no commission plan yet. Ask your manager.')],
  [/country/, msg('Your plan does not pay for traders from this country')],
  [/^product /, msg('Your plan does not pay for this challenge')],
  [/under the minimum/, msg('The price is below the minimum your plan pays for')],
  [/first purchase/i, msg('Your plan pays for a trader’s first purchase only')],
  [/cap is reached/, msg('You have reached the most your plan pays for now')],
];
const NOTHING = msg('Your plan pays nothing for this');

export function earningReason(skipped: Earning['skipped']): string {
  for (const s of skipped) for (const [pattern, text] of REASONS) if (pattern.test(s.reason)) return text;
  return NOTHING;
}

export interface EarningView {
  cents: number;
  /** When the partner's tier pays more (or less) than that once the period is settled */
  atTierCents: number | null;
  holdDays: number;
  /** Set when it pays nothing */
  reason: string | null;
  lines: { kind: string; cents: number }[];
}

const view = (e: Earning): EarningView => ({
  cents: e.nowCents,
  atTierCents: e.atTierCents !== e.nowCents ? e.atTierCents : null,
  holdDays: e.holdDays,
  reason: e.lines.length ? null : earningReason(e.skipped),
  lines: e.lines.map((l) => ({ kind: l.kind, cents: l.amountCents })),
});

async function inBatches<A, B>(items: readonly A[], size: number, fn: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = [];
  for (let i = 0; i < items.length; i += size)
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

export interface PreviewOptions {
  affiliateId: string;
  brandId: string;
  /** Campaigns the caller may see (a team member limited to some), or null for all */
  campaignIds: string[] | null;
  campaignId?: string | null;
  country?: string | null;
  /** One sale to work out as well: a challenge at a price after discount, in the base currency */
  sample?: { productId: string | null; amountCents: number | null; first: boolean } | null;
  now?: Date;
}

export async function earningsPreview(db: PrismaClient, o: PreviewOptions) {
  const now = o.now ?? new Date();
  const [brand, products, campaigns] = await Promise.all([
    db.brand.findUniqueOrThrow({ where: { id: o.brandId }, select: { baseCurrency: true } }),
    db.product.findMany({
      where: { brandId: o.brandId, active: true, priceCents: { gt: 0 } },
      orderBy: [{ type: 'asc' }, { accountSize: 'asc' }, { priceCents: 'asc' }, { name: 'asc' }],
      take: MAX_PRODUCTS,
      select: {
        id: true,
        name: true,
        type: true,
        steps: true,
        accountSize: true,
        priceCents: true,
        currency: true,
      },
    }),
    // Campaigns with their own plan: there the same sale can pay something else
    db.campaign.findMany({
      where: {
        affiliateId: o.affiliateId,
        ...(o.campaignIds && { id: { in: o.campaignIds } }),
        planAssignments: {
          some: {
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
            plan: { status: 'ACTIVE' },
          },
        },
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
  ]);
  const campaignId = campaigns.some((c) => c.id === o.campaignId) ? (o.campaignId as string) : null;
  const ctx = await earningContext(db, {
    brandId: o.brandId,
    affiliateId: o.affiliateId,
    campaignId,
    at: now,
  });
  const plan = ctx.plan;
  const rules = readQualification(plan?.qualification).rules;
  // A plan that names its countries pays for no unknown one: show what it pays in the first of them
  const country = o.country ?? rules.allowCountries?.[0] ?? null;
  const rate = new Map<string, number | null>();
  for (const c of new Set(products.map((p) => p.currency)))
    rate.set(c, c === brand.baseCurrency ? 1 : await fxRate(db, c, brand.baseCurrency, now));
  const toBase = (cents: number, currency: string) => {
    const r = rate.get(currency);
    return r ? Math.round(cents * r) : null;
  };
  const sale = (s: Omit<SampleSale, 'traderCountry'>) =>
    saleEarning(db, ctx, { ...s, traderCountry: country }).then(view);
  const paysPerSale = !plan || !['CPL', 'CPC'].includes(plan.type);

  const rows = paysPerSale
    ? await inBatches(products, 6, async (p) => {
        const base = toBase(p.priceCents, p.currency);
        const once = p.type === 'CHALLENGE' || p.type === 'OTHER';
        const of = (first: boolean) =>
          base == null
            ? null
            : sale({
                type: p.type === 'RESET' ? 'RESET' : 'PURCHASE',
                amountCents: base,
                productId: p.id,
                isFirstPurchase: first,
              });
        const [first, later] = await Promise.all([once ? of(true) : null, of(false)]);
        return { ...p, baseCents: base, first, later };
      })
    : [];

  let sample: (EarningView & { amountCents: number }) | null = null;
  if (o.sample && paysPerSale) {
    const p = products.find((x) => x.id === o.sample?.productId) ?? null;
    const amountCents = o.sample.amountCents ?? (p ? toBase(p.priceCents, p.currency) : null);
    if (amountCents != null)
      sample = {
        amountCents,
        ...(await sale({
          type: p?.type === 'RESET' ? 'RESET' : 'PURCHASE',
          amountCents,
          productId: p?.id ?? null,
          isFirstPurchase: o.sample.first && p?.type !== 'RESET',
        })),
      };
  }
  const keep = (cents: number) => (ctx.splitPercent ? cents - splitShare(cents, ctx.splitPercent) : cents);

  return {
    currency: brand.baseCurrency,
    plan: plan && { name: plan.name, type: plan.type, headline: planHeadline(plan) },
    country,
    /** The country was not asked for: the plan pays in some countries only, this is one of them */
    countryAssumed: !o.country && country != null,
    campaignId,
    campaigns,
    products: rows,
    sample,
    lead: plan?.type === 'CPL' ? view(await leadEarning(db, ctx, country)) : null,
    click: plan?.type === 'CPC' ? view(await clickEarning(db, ctx, country)) : null,
    /** A formula plan: what the running month or quarter comes to so far */
    period: ctx.formula && {
      key: ctx.formula.period.key,
      end: ctx.formula.period.end,
      soFarCents: keep(ctx.formula.soFarCents),
    },
    tier: ctx.tier && { level: ctx.tier.level, periodEnd: ctx.tier.period.end },
    splitPercent: ctx.splitPercent && String(Number(ctx.splitPercent)),
    bonuses: plan
      ? readMilestones(plan.milestones).rules.map((m) => ({
          event: m.event,
          stage: m.stage ?? null,
          cents: keep(m.amountCents),
          once: m.oncePerTrader,
        }))
      : [],
    notes: {
      allowCountries: rules.allowCountries ?? [],
      blockCountries: rules.blockCountries ?? [],
      maxDays: rules.maxDaysClickToPurchase ?? null,
      months: plan?.revShareScope === 'ALL_PURCHASES' ? (plan?.durationMonths ?? null) : null,
      lessFees: !!plan?.deductPaymentFees,
      highWaterMark: !!plan?.highWaterMark,
      payoutsDeducted: !!plan?.deductTraderPayouts,
    },
  };
}
export type EarningsPreview = Awaited<ReturnType<typeof earningsPreview>>;
