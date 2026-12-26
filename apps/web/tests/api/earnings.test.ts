/**
 * P4 step 2 against the running app (SPEC BEY-1): what the portal says a partner earns for a sale
 * is the commission written when that sale comes in, for every plan type, with product rules,
 * boosts, tiers, the master's share, another currency and a campaign's own plan. And earnings by
 * month (BEY-3) add up to the statement and the balance, through payments, refunds and failures.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import {
  adjustPayment,
  approvePayment,
  balanceSummary,
  closeCycle,
  fxRate,
  markFailed,
  markPaid,
  matureCommissions,
  settlePlanPeriods,
  settleTierPeriods,
} from '@fb/engine';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, setPartnerStatus } from '../helpers/db';
import { TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
const source = `earn_${run}`;
const plans: string[] = [];
const products: Record<'small' | 'big' | 'out' | 'euro', { id: string; externalId: string }> = {} as never;
const affiliates: string[] = [];
const promotions: string[] = [];
const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const DAY = 86_400_000;
const now = new Date();
const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2));

type Partner = Awaited<ReturnType<typeof partner>>;
async function partner(
  plan: Prisma.CommissionPlanUncheckedCreateInput | null,
  affiliate: Prisma.AffiliateUncheckedUpdateInput = {},
) {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  affiliates.push(p.affiliate.id);
  if (Object.keys(affiliate).length)
    await prisma.affiliate.update({ where: { id: p.affiliate.id }, data: affiliate });
  let planId = '';
  if (plan) {
    planId = (await prisma.commissionPlan.create({ data: plan })).id;
    plans.push(planId);
    await prisma.planAssignment.create({
      data: { planId, affiliateId: p.affiliate.id, effectiveFrom: new Date('2026-01-01T00:00:00Z') },
    });
  }
  const client = new TestClient();
  await client.signIn(p.email, p.password);
  const preview = async (query: Record<string, string> = {}) => {
    const r = await client.request(`/api/affiliate/earnings/preview?${new URLSearchParams(query)}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  return { ...p, id: p.affiliate.id, code: p.affiliate.referralCode, planId, client, preview };
}
const name = (t: string) => `Earn ${t} ${run} ${randomBytes(2).toString('hex')}`;

let n = 0;
async function trader(who: Partner, opts: { country?: string | null; campaignId?: string } = {}) {
  const t = {
    externalId: `tr-${run}-${++n}`,
    ...(opts.country !== null && { country: opts.country ?? 'GB' }),
  };
  const r = await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${t.externalId}`,
      occurredAt: new Date(),
      trader: t,
      attribution: { referralCode: who.code },
      raw: {},
    },
    ctx,
  );
  if (opts.campaignId) {
    const click = await prisma.click.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        affiliateId: who.id,
        campaignId: opts.campaignId,
        landingUrl: 'https://example.com/',
      } as never,
    });
    await prisma.trader.updateMany({
      where: { platform: source, externalId: t.externalId },
      data: { clickId: click.id },
    });
  }
  return { ...t, signupEventId: r.eventId };
}

async function buy(
  t: { externalId: string },
  product: { externalId: string } | null,
  cents: number,
  extra: Record<string, unknown> = {},
) {
  const id = `o-${t.externalId}-${++n}`;
  const r = await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: id,
      orderId: id,
      occurredAt: new Date(),
      trader: { externalId: t.externalId },
      ...(product && { product: { externalId: product.externalId } }),
      amountCents: cents,
      currency: 'USD',
      raw: {},
      ...extra,
    },
    ctx,
  );
  return r.eventId as string;
}

/** What the partner was given for an event, the share given to the master taken off. */
async function written(who: Partner, eventId: string) {
  const own = await prisma.commission.findMany({
    where: { eventId, affiliateId: who.id, tierLevel: 0, kind: { not: 'SPLIT' } },
    select: { id: true, amountCents: true },
  });
  const split = await prisma.commission.findMany({
    where: { affiliateId: who.id, kind: 'SPLIT', sourceCommissionId: { in: own.map((c) => c.id) } },
    select: { amountCents: true },
  });
  return [...own, ...split].reduce((s, c) => s + c.amountCents, 0);
}

const row = (body: { products: { id: string }[] }, p: { id: string }) =>
  body.products.find((x) => x.id === p.id) as unknown as {
    baseCents: number;
    first: { cents: number; atTierCents: number | null; reason: string | null };
    later: { cents: number; atTierCents: number | null; reason: string | null };
  };

/** The table's first and later purchase against the same two sales coming in. */
async function matches(who: Partner, p: { id: string; externalId: string }, opts = {}) {
  const r = row(await who.preview({ country: 'GB' }), p);
  const t = await trader(who, opts);
  expect(await written(who, await buy(t, p, r.baseCents)), 'first purchase').toBe(r.first.cents);
  const again = row(await who.preview({ country: 'GB' }), p);
  expect(await written(who, await buy(t, p, r.baseCents)), 'later purchase').toBe(again.later.cents);
  return r;
}

beforeAll(async () => {
  const make = (key: string, data: Partial<Prisma.ProductUncheckedCreateInput>) =>
    prisma.product.create({
      data: {
        externalId: `${source}-${key}`,
        name: `Earn ${key} ${run}`,
        type: 'CHALLENGE',
        steps: 2,
        accountSize: 50_000,
        priceCents: 29_900,
        currency: 'USD',
        ...data,
      },
    });
  products.small = await make('small', {});
  products.big = await make('big', { accountSize: 200_000, priceCents: 99_900 });
  products.out = await make('out', { accountSize: 10_000, priceCents: 9_900 });
  products.euro = await make('euro', { priceCents: 33_300, currency: 'EUR' });
});

afterAll(async () => {
  // The ledger first: it keeps the commissions, and they the events
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.click.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.dailyStat.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.promotion.deleteMany({ where: { id: { in: promotions } } });
  await prisma.affiliateSplit.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.product.deleteMany({ where: { id: { in: Object.values(products).map((p) => p.id) } } });
  await cleanup();
});

describe('what a sale pays is what the portal said (BEY-1)', () => {
  it('CPA, with a product’s own amount and a product left out', async () => {
    const p = await partner({
      name: name('CPA'),
      type: 'CPA',
      cpaCents: 5_000,
      productRules: {
        create: [
          { productId: products.big.id, cpaCents: 8_000 },
          { productId: products.out.id, excluded: true },
        ],
      },
    } as never);
    const small = await matches(p, products.small);
    expect(small.first.cents).toBe(5_000);
    expect(small.later).toMatchObject({
      cents: 0,
      reason: 'Your plan pays for a trader’s first purchase only',
    });
    expect((await matches(p, products.big)).first.cents).toBe(8_000);
    const out = await matches(p, products.out);
    expect(out.first).toMatchObject({ cents: 0, reason: 'Your plan does not pay for this challenge' });
  });

  it('RevShare on the first purchase, with a minimum price', async () => {
    const p = await partner({
      name: name('RS'),
      type: 'REVSHARE',
      revSharePercent: '17.35',
      revShareScope: 'FIRST_PURCHASE',
      qualification: { minPurchaseCents: 10_000 },
    });
    expect((await matches(p, products.small)).first.cents).toBe(5_188);
    const out = await matches(p, products.out);
    expect(out.first.reason).toBe('The price is below the minimum your plan pays for');
    // The calculator: any price after a discount
    const s = (await p.preview({ product: products.big.id, amount: '74925' })).sample;
    expect(s).toMatchObject({ amountCents: 74_925, cents: 12_999 });
    expect(await written(p, await buy(await trader(p), products.big, 74_925))).toBe(s.cents);
  });

  it('RevShare on every purchase, less payment fees, for a challenge sold in euros', async () => {
    const p = await partner({
      name: name('RS all'),
      type: 'REVSHARE',
      revSharePercent: '20',
      revShareScope: 'ALL_PURCHASES',
      deductPaymentFees: true,
      paymentFeePercent: '3',
    });
    const all = await matches(p, products.small);
    expect(all.first.cents).toBe(5_801);
    expect(all.later.cents).toBe(5_801);
    const rate = await fxRate(prisma, 'EUR', 'USD', new Date());
    const euro = row(await p.preview(), products.euro);
    if (rate == null) expect(euro.first).toBeNull();
    else {
      const id = await buy(await trader(p), products.euro, 33_300, { currency: 'EUR' });
      expect(await written(p, id)).toBe(euro.first.cents);
    }
  });

  it('a hybrid plan with a running boost and a share for the master', async () => {
    const master = await partner(null);
    const p = await partner(
      {
        name: name('Hybrid'),
        type: 'HYBRID',
        cpaCents: 3_000,
        revSharePercent: '10',
        revShareScope: 'ALL_PURCHASES',
      },
      { masterId: master.id },
    );
    const boost = await prisma.promotion.create({
      data: {
        kind: 'BOOST',
        name: name('Boost'),
        startsAt: new Date(now.getTime() - DAY),
        endsAt: new Date(now.getTime() + DAY),
        affiliateIds: [p.id],
        revSharePercent: '2.5',
        cpaCents: 1_000,
      },
    });
    promotions.push(boost.id);
    await prisma.affiliateSplit.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        affiliateId: p.id,
        masterId: master.id,
        percent: '33.33',
        effectiveFrom: new Date(now.getTime() - DAY),
      },
    });
    const r = await matches(p, products.small);
    // 3000 CPA + 2990 RevShare + 1748 boost, each a third less
    expect(r.first.cents).toBeGreaterThan(5_100);
    expect(r.first.cents).toBeLessThan(5_200);
    expect((await p.preview()).splitPercent).toBe('33.33');
    // A master who is blocked gets nothing, so the partner keeps all of it
    await setPartnerStatus(master.user.id, 'SUSPENDED');
    expect((await matches(p, products.small)).first.cents).toBe(7_738);
  });

  it('a plan with tiers: the plan’s rate now, the tier’s once the month is settled', async () => {
    const p = await partner({
      name: name('Tiers'),
      type: 'REVSHARE',
      revSharePercent: '10',
      revShareScope: 'ALL_PURCHASES',
      tiers: {
        kpi: 'purchases',
        period: 'MONTH',
        mode: 'RETROACTIVE',
        levels: [{ from: 1, revSharePercent: '15' }],
      },
    });
    await buy(await trader(p), products.small, 29_900);
    const r = await matches(p, products.big);
    expect(r.first).toMatchObject({ cents: 9_990, atTierCents: 14_985 });
    const settled = await settleTierPeriods(prisma, { now: nextMonth, affiliateId: p.id, periods: 1 });
    expect(settled).toHaveLength(1);
    const all = await prisma.commission.aggregate({
      where: { affiliateId: p.id },
      _sum: { amountCents: true },
    });
    // Three sales at 15%: 299 + 999 + 999
    expect(all._sum.amountCents).toBe(4_485 + 2 * (r.first.atTierCents ?? 0));
  });

  it('a campaign with its own plan', async () => {
    const p = await partner({ name: name('Base'), type: 'CPA', cpaCents: 1_000 });
    const campaign = await prisma.campaign.create({
      data: { affiliateId: p.id, name: 'VIP', key: `vip-${run}` } as never,
    });
    const plan = await prisma.commissionPlan.create({
      data: { name: name('Campaign'), type: 'CPA', cpaCents: 9_000 },
    });
    plans.push(plan.id);
    await prisma.planAssignment.create({
      data: { planId: plan.id, campaignId: campaign.id, effectiveFrom: new Date(now.getTime() - DAY) },
    });
    const body = await p.preview({ campaign: campaign.id });
    expect(body.campaigns).toEqual([{ id: campaign.id, name: 'VIP' }]);
    expect(row(body, products.small).first.cents).toBe(9_000);
    const t = await trader(p, { campaignId: campaign.id });
    expect(await written(p, await buy(t, products.small, 29_900))).toBe(9_000);
    expect(row(await p.preview(), products.small).first.cents).toBe(1_000);
    // Another partner's campaign is not theirs to ask about
    const other = await partner({ name: name('Other'), type: 'CPA', cpaCents: 700 });
    expect(row(await other.preview({ campaign: campaign.id }), products.small).first.cents).toBe(700);
  });

  it('a plan for some countries only: what it pays there, and nothing elsewhere', async () => {
    const p = await partner({
      name: name('Countries'),
      type: 'CPA',
      cpaCents: 4_000,
      qualification: { allowCountries: ['DE', 'FR'] },
    });
    const any = await p.preview();
    expect(any).toMatchObject({
      country: 'DE',
      countryAssumed: true,
      notes: { allowCountries: ['DE', 'FR'] },
    });
    expect(row(any, products.small).first.cents).toBe(4_000);
    const gb = await matches(p, products.small);
    expect(gb.first).toMatchObject({
      cents: 0,
      reason: 'Your plan does not pay for traders from this country',
    });
    expect((await p.client.request('/api/affiliate/earnings/preview?country=XX')).status).toBe(400);
  });

  it('CPL: per sign-up, and nothing once the cap is reached', async () => {
    const p = await partner({ name: name('CPL'), type: 'CPL', cplCents: 700, caps: { perDay: 1 } });
    const before = await p.preview({ country: 'GB' });
    expect(before).toMatchObject({ lead: { cents: 700, reason: null }, products: [], click: null });
    expect(await written(p, (await trader(p)).signupEventId as string)).toBe(700);
    const after = (await p.preview({ country: 'GB' })).lead;
    expect(after).toMatchObject({ cents: 0, reason: 'You have reached the most your plan pays for now' });
    expect(await written(p, (await trader(p)).signupEventId as string)).toBe(after.cents);
  });

  it('CPC: per unique click, settled when the day is over', async () => {
    const p = await partner({ name: name('CPC'), type: 'CPC', cpcCents: 35 });
    const { click } = await p.preview();
    expect(click.cents).toBe(35);
    await prisma.click.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        affiliateId: p.id,
        isUnique: true,
        landingUrl: 'https://example.com/',
      } as never,
    });
    const r = await settlePlanPeriods(prisma, {
      affiliateId: p.id,
      planId: p.planId,
      now: new Date(Date.now() + DAY),
    });
    expect(r.clicks.reduce((s, c) => s + c.deltaCents, 0)).toBe(click.cents);
  });

  it('a formula plan: what the sale adds to the month', async () => {
    const p = await partner({
      name: name('Formula'),
      type: 'FORMULA',
      formula: { expression: '12% * netRevenueCents + 2500 * firstPurchases', period: 'MONTH' },
    });
    await buy(await trader(p), products.small, 29_900);
    const body = await p.preview({ country: 'GB' });
    expect(body.period.soFarCents).toBe(3_588 + 2_500);
    const r = row(body, products.big);
    expect(r.first.cents).toBe(11_988 + 2_500);
    expect(r.later.cents).toBe(11_988);
    await buy(await trader(p), products.big, 99_900);
    // The settlement looks for partners in the daily totals
    await refreshDailyStats(prisma);
    const s = await settlePlanPeriods(prisma, {
      affiliateId: p.id,
      planId: p.planId,
      now: nextMonth,
      periods: 1,
    });
    expect(s.formulas.reduce((x, f) => x + f.deltaCents, 0)).toBe(body.period.soFarCents + r.first.cents);
  });

  it('a high-water mark plan: the same RevShare, with the note', async () => {
    const p = await partner({
      name: name('HWM'),
      type: 'REVSHARE',
      revSharePercent: '25',
      revShareScope: 'ALL_PURCHASES',
      highWaterMark: true,
    });
    const r = await matches(p, products.small);
    expect(r.first.cents).toBe(7_475);
    expect((await p.preview()).notes.highWaterMark).toBe(true);
  });
});

describe('earnings by month (BEY-3)', () => {
  const at = (day: string, hour = 12) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);
  const months = async (who: Partner) => {
    const r = await who.client.request('/api/affiliate/earnings/months');
    expect(r.status).toBe(200);
    return r.body;
  };
  /** The statement's payments and adjustments of a month, read over the statement's own route. */
  async function onStatement(who: Partner, from: string, to: string) {
    const r = await who.client.request(`/api/affiliate/statement?from=${from}T00:00:00Z&to=${to}T00:00:00Z`);
    const sum = (f: (e: { type: string; order: string | null }) => boolean) =>
      r.body.entries.filter(f).reduce((s: number, e: { amountCents: number }) => s + e.amountCents, 0);
    return { paid: 0 - sum((e) => e.type.startsWith('PAYMENT')), closing: r.body.closingCents };
  }

  it('adds up to the statement and the balance after every step', async () => {
    const p = await partner({
      name: name('Months'),
      type: 'REVSHARE',
      revSharePercent: '20',
      revShareScope: 'ALL_PURCHASES',
      holdDays: 14,
      carryNegative: true,
    });
    const zone = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).statsTimeZone;
    expect(zone, 'this test counts in UTC months').toBe('UTC');
    const empty = await months(p);
    expect(empty.totals).toMatchObject({ earnedCents: 0, owedCents: 0 });
    await p.client.request('/api/affiliate/payout-accounts', {
      json: { methodKey: 'paypal', details: { email: `months.${run}@example.com` } },
    });
    await prisma.affiliatePayoutAccount.updateMany({
      where: { affiliateId: p.id },
      data: { holdUntil: null, createdAt: at('2026-08-01') },
    });

    const event = (type: string, id: string, day: string, cents: number, orderId = id) =>
      ingestEvent(
        prisma,
        {
          type,
          externalId: `${run}-${id}`,
          orderId: `${run}-${orderId}`,
          occurredAt: at(day),
          trader: { externalId: `m-${run}`, country: 'GB' },
          attribution: { referralCode: p.code },
          ...(type !== 'SIGNUP' && { amountCents: cents, currency: 'USD' }),
          raw: {},
        } as never,
        ctx,
        { now: at(day, 13) },
      );
    const pay = async (day: string, label: string) => {
      await matureCommissions(prisma, { now: at(day) });
      const c = await closeCycle(prisma, {
        brandId: DEFAULT_BRAND_ID,
        frequency: 'ADHOC',
        label: `${label}-${run}`,
        cutoff: at(day),
        affiliateIds: [p.id],
        now: at(day),
      });
      return (await prisma.payment.findFirstOrThrow({ where: { cycleId: c.cycleId } })).id;
    };
    /** Both sides of the check, against the engine's own balance. */
    const check = async () => {
      const m = await months(p);
      const b = await balanceSummary(prisma, p.id);
      expect(m.check).toEqual({
        statementCents: b.balanceCents,
        notOnStatementCents: b.pendingCents + b.readyCents + b.inApprovalCents,
        owedCents: m.totals.owedCents,
        equal: true,
      });
      expect(m.totals.paidCents).toBe(b.paidCents);
      return Object.fromEntries(m.months.map((x: { month: string }) => [x.month, x]));
    };

    await event('SIGNUP', 'su', '2026-09-01', 0);
    await event('PURCHASE', 'a', '2026-09-10', 50_000);
    expect((await check())['2026-09']).toMatchObject({ earnedCents: 10_000, owedCents: 10_000 });

    // Paid in October, then refunded in full in November: the month of the refund takes it back
    const first = await pay('2026-10-05', 'oct');
    await approvePayment(prisma, first, { now: at('2026-10-05', 13) });
    await check();
    await markPaid(prisma, first, { now: at('2026-10-06') });
    await event('PURCHASE', 'b', '2026-10-31', 30_000);
    await event('REFUND', 'ra', '2026-11-03', 50_000, 'a');
    const third = await event('PURCHASE', 'c', '2026-11-04', 100_000);
    expect(third.status).toBe('PROCESSED');
    const x = await check();
    expect(x['2026-09']).toMatchObject({
      earnedCents: 10_000,
      takenBackCents: 0,
      owedCents: 10_000,
      ofMonth: { heldCents: 0, paidCents: 0, unpaidCents: 0 },
    });
    expect(x['2026-10']).toMatchObject({ earnedCents: 6_000, paidCents: 10_000, owedCents: 6_000 });
    expect(x['2026-11']).toMatchObject({ earnedCents: 20_000, takenBackCents: 10_000, owedCents: 16_000 });

    // A bonus, approval, payment, and the bank sends it back in December
    const second = await pay('2026-11-25', 'nov');
    await adjustPayment(prisma, second, { amountCents: 1_500 }, 'Launch bonus', {
      now: at('2026-11-25', 13),
    });
    await approvePayment(prisma, second, { now: at('2026-11-25', 14) });
    await markPaid(prisma, second, { now: at('2026-11-26') });
    const paid = await check();
    expect(paid['2026-11']).toMatchObject({ adjustedCents: 1_500, paidCents: 17_500, owedCents: 0 });
    expect(paid['2026-11'].ofMonth).toMatchObject({
      releasedCents: 20_000,
      paidCents: 20_000,
      unpaidCents: 0,
    });
    const nov = await onStatement(p, '2026-11-01', '2026-12-01');
    expect(nov).toEqual({ paid: 17_500, closing: paid['2026-11'].owedCents });
    await markFailed(prisma, second, 'Account closed', { now: at('2026-12-02') });
    await event('PURCHASE', 'd', '2026-12-10', 10_000);
    const last = await check();
    expect(last['2026-12']).toMatchObject({ earnedCents: 2_000, paidCents: -17_500, owedCents: 19_500 });
    expect(last['2026-12'].ofMonth).toMatchObject({ heldCents: 2_000, unpaidCents: 2_000 });
    expect((await onStatement(p, '2026-12-01', '2027-01-01')).paid).toBe(-17_500);

    // The same numbers as files
    const csv = await p.client.request('/api/affiliate/earnings/months?format=csv');
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(csv.body).toContain('2026-11,200.00,100.00,15.00,175.00,0.00,');
    expect(csv.body).toMatch(/Total,380\.00,100\.00,15\.00,100\.00,195\.00/);
    const pdf = await p.client.request('/api/affiliate/earnings/months?format=pdf');
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(String(pdf.body).startsWith('%PDF')).toBe(true);
  });
});

describe('who may see it', () => {
  it('signed-in partners only, and not when commission is hidden from partners', async () => {
    expect((await new TestClient().request('/api/affiliate/earnings/preview')).status).toBe(401);
    const p = await partner({ name: name('Hidden'), type: 'CPA', cpaCents: 100 });
    const key = { brandId: DEFAULT_BRAND_ID, audience: 'partner' };
    const before = await prisma.reportColumnRule.findUnique({ where: { brandId_audience: key } });
    await prisma.reportColumnRule.upsert({
      where: { brandId_audience: key },
      create: { ...key, hidden: ['commissionCents'] },
      update: { hidden: ['commissionCents'] },
    });
    try {
      expect(await p.preview()).toEqual({ hidden: true });
    } finally {
      if (before)
        await prisma.reportColumnRule.update({
          where: { brandId_audience: key },
          data: { hidden: before.hidden },
        });
      else await prisma.reportColumnRule.delete({ where: { brandId_audience: key } });
    }
  });
});
