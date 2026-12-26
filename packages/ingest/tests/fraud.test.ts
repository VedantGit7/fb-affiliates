/**
 * Fraud rules and the review queue (step 2.5) against the real database: each rule of the pack
 * fires on the case it is for (FRD-2, BEY-10), a flagged purchase earns nothing until approved
 * and nothing at all when rejected (FRD-3), and the partner's risk and trust levels set the review
 * threshold, the routing, the hold days and payment holds (FRD-4).
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import {
  approvePayment,
  assessEvent,
  closeCycle,
  type FraudContext,
  fingerprintSecret,
  fraudContext,
  markCompliant,
  matureCommissions,
  paymentHash,
  previewRecalculation,
  refreshPartnerRisk,
} from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import { hashIp } from '@fb/shared/ip';
import { newPostbackSecret } from '@fb/shared/postbacks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideReview, encryptPostbackSecret, type IngestContext, ingestEvent, ReviewError } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `fraud_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
const cycles: string[] = [];
const runs: string[] = [];
const coupons: string[] = [];
const day = (d: string) => new Date(`${d}T12:00:00Z`);
const at = (d: string, seconds: number) => new Date(day(d).getTime() + seconds * 1000);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
let secret: string;
let context: FraudContext;

/** A partner on a 10% RevShare plan (7 days' hold) */
async function partner(
  data: Partial<Prisma.AffiliateUncheckedCreateInput> = {},
  user: { email?: string; name?: string } = {},
) {
  const u = await prisma.user.create({
    data: {
      email: user.email ?? `fraud.${run}.${++n}@fb.test`,
      name: user.name ?? `Fraud Tester ${run}${n}`,
      role: 'AFFILIATE',
      status: 'ACTIVE',
    },
  });
  users.push(u.id);
  const a = await prisma.affiliate.create({
    data: {
      status: u.status,
      userId: u.id,
      referralCode: `FR${randomBytes(4).toString('hex').toUpperCase()}`,
      ...data,
    },
  });
  await markCompliant(prisma, a.id);
  affiliates.push(a.id);
  const p = await prisma.commissionPlan.create({
    data: {
      name: uid('plan'),
      type: 'REVSHARE',
      revSharePercent: 10,
      revShareScope: 'ALL_PURCHASES',
      holdDays: 7,
    },
  });
  plans.push(p.id);
  await prisma.planAssignment.create({
    data: { planId: p.id, affiliateId: a.id, effectiveFrom: day('2026-01-01') },
  });
  return { ...a, email: u.email, name: u.name, userId: u.id };
}

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type' | 'occurredAt' | 'trader'>) =>
  ingestEvent(prisma, { externalId: uid('ev'), raw: {}, ...e }, ctx, {
    now: new Date(e.occurredAt.getTime() + 3_600_000),
  });

type Trader = CanonicalEvent['trader'];

/** A sign-up with the partner's code and a $100 purchase a minute later */
async function sale(
  referralCode: string,
  d: string,
  opts: {
    trader?: Partial<Trader>;
    client?: CanonicalEvent['client'];
    attribution?: CanonicalEvent['attribution'];
    signupAt?: Date;
    buyAt?: Date;
  } = {},
) {
  const trader: Trader = { externalId: uid('tr'), country: 'GB', ...opts.trader };
  await ingest({
    type: 'SIGNUP',
    occurredAt: opts.signupAt ?? day(d),
    trader,
    attribution: opts.attribution ?? { referralCode },
    client: opts.client,
  });
  const order = uid('ord');
  const r = await ingest({
    type: 'PURCHASE',
    occurredAt: opts.buyAt ?? at(d, 60),
    trader,
    amountCents: 10_000,
    currency: 'USD',
    externalId: order,
    orderId: order,
    client: opts.client,
  });
  return { trader, order, eventId: r.eventId as string };
}

const event = (id: string) => prisma.platformEvent.findUniqueOrThrow({ where: { id } });
const reasons = async (id: string) =>
  (((await event(id)).riskReasons as { key: string; detail: string }[] | null) ?? []).map((r) => r.key);
const commissionsOf = (eventId: string) => prisma.commission.findMany({ where: { eventId } });

/** Scores an event again with changed rule settings (no hold: the threshold is out of reach) */
async function rescore(eventId: string, change: (c: FraudContext) => void) {
  const c: FraudContext = structuredClone(context);
  c.settings.thresholds = { NEW: 101, STANDARD: 101, TRUSTED: 101 };
  c.settings.reviewAllHighRisk = false;
  change(c);
  await prisma.platformEvent.update({ where: { id: eventId }, data: { reviewStatus: null } });
  const a = await prisma.$transaction((tx) => assessEvent(tx, eventId, { context: c }));
  return a?.reasons.map((r) => r.key) ?? [];
}
const rule = (c: FraudContext, key: string) => {
  const r = c.rules.find((x) => x.key === key);
  if (!r) throw new Error(key);
  return r;
};

beforeAll(async () => {
  secret = fingerprintSecret() as string;
  expect(secret, 'IP_HASH_SECRET must be set for these tests').toBeTruthy();
  context = await fraudContext(prisma, DEFAULT_BRAND_ID);
});

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions and reviews cascade
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.recalculationRun.deleteMany({ where: { id: { in: runs } } });
  // Invoices and payment parts belong to payments (P2 step 2.7)
  await prisma.invoice.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentPart.deleteMany({ where: { payment: { affiliateId: { in: affiliates } } } });
  await prisma.payment.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentCycle.deleteMany({ where: { id: { in: cycles } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.coupon.deleteMany({ where: { code: { in: coupons } } });
  await prisma.postbackDelivery.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.postback.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.affiliatePayoutAccount.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } }); // affiliates, clicks, sessions cascade
  await prisma.$disconnect();
});

describe('the rule pack (FRD-2, BEY-10)', () => {
  it('a clean sale scores 0 and earns as usual', async () => {
    const a = await partner();
    const s = await sale(a.referralCode, '2026-11-02');
    const ev = await event(s.eventId);
    expect(ev).toMatchObject({ riskScore: 0, reviewStatus: null });
    expect(await commissionsOf(s.eventId)).toHaveLength(1);
  });

  it('same IP as the partner: the buyer used an IP the partner signed in from', async () => {
    const a = await partner();
    await prisma.session.create({
      data: {
        token: uid('tok'),
        userId: a.userId,
        ipAddress: '203.0.113.77',
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const s = await sale(a.referralCode, '2026-11-03', { client: { ip: '203.0.113.77' } });
    expect(await reasons(s.eventId)).toContain('same_ip_as_partner');
    const other = await sale(a.referralCode, '2026-11-03', { client: { ip: '198.51.100.9' } });
    expect(await reasons(other.eventId)).not.toContain('same_ip_as_partner');
  });

  it('self-referral: an email alias, the partner’s name, or their payout details', async () => {
    const a = await partner({}, { email: `john.${run}@fb.test`, name: `John Q ${run}` });
    // A "+tag" alias of the partner's own email
    const alias = await sale(a.referralCode, '2026-11-04', { trader: { email: `john.${run}+x@fb.test` } });
    expect(await reasons(alias.eventId)).toContain('self_referral');
    // The partner's name, in another order and case
    const named = await sale(a.referralCode, '2026-11-04', { trader: { name: `q ${run} JOHN` } });
    expect(await reasons(named.eventId)).toContain('self_referral');
    // Paid from the wallet the partner gets paid to
    const wallet = `TQ${run}walletaddress`;
    const method = await prisma.payoutMethodSetting.findUniqueOrThrow({
      where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'usdt_trc20' } },
    });
    await prisma.affiliatePayoutAccount.create({
      data: {
        verifiedAt: new Date(), // confirmed by email (FIN-4b)
        affiliateId: a.id,
        methodId: method.id,
        detailsEncrypted: 'test-not-encrypted',
        detailsFingerprint: paymentHash(wallet, secret),
        preview: 'usdt',
      },
    });
    const paid = await sale(a.referralCode, '2026-11-04', { client: { paymentFingerprint: ` ${wallet} ` } });
    expect(await reasons(paid.eventId)).toContain('self_referral');
    // Someone else entirely
    const clean = await sale(a.referralCode, '2026-11-04', { trader: { email: `mary.${run}@fb.test` } });
    expect(await reasons(clean.eventId)).not.toContain('self_referral');
  });

  it('VPN, proxy or data-centre IP: the buyer’s, or much of the partner’s traffic', async () => {
    const a = await partner();
    const vpn = await sale(a.referralCode, '2026-11-05', { client: { proxy: true } });
    expect(await reasons(vpn.eventId)).toContain('datacentre_ip');
    const b = await partner();
    await prisma.click.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({
        affiliateId: b.id,
        createdAt: at('2026-11-05', -3600 - i),
        isBot: i < 4,
        botReason: i < 4 ? 'data-centre IP' : null,
      })),
    });
    const s = await sale(b.referralCode, '2026-11-05');
    expect(await reasons(s.eventId)).not.toContain('datacentre_ip'); // fewer clicks than the minimum
    expect(
      await rescore(s.eventId, (c) => {
        rule(c, 'datacentre_ip').params.minClicks = 10;
      }),
    ).toContain('datacentre_ip'); // 40% of 10 clicks ≥ 30%
  });

  it('bots and bad user agents: the buyer’s browser, or the partner’s traffic', async () => {
    const a = await partner();
    const bot = await sale(a.referralCode, '2026-11-06', { client: { userAgent: 'python-requests/2.31' } });
    expect(await reasons(bot.eventId)).toContain('bot_traffic');
    const human = await sale(a.referralCode, '2026-11-06', {
      client: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0' },
    });
    expect(await reasons(human.eventId)).not.toContain('bot_traffic');
    await prisma.click.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({
        affiliateId: a.id,
        createdAt: at('2026-11-06', -60 - i),
        isBot: i < 5,
        botReason: i < 5 ? 'bot user agent (headless)' : null,
      })),
    });
    expect(
      await rescore(human.eventId, (c) => {
        rule(c, 'bot_traffic').params.minClicks = 10;
      }),
    ).toContain('bot_traffic');
  });

  it('click flooding: one IP clicked the partner’s links many times', async () => {
    const a = await partner();
    const ipHash = hashIp('192.0.2.50', secret);
    await prisma.click.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({
        affiliateId: a.id,
        ipHash,
        createdAt: at('2026-11-07', -600 - i),
      })),
    });
    const s = await sale(a.referralCode, '2026-11-07');
    expect(await reasons(s.eventId)).toContain('click_flooding');
    expect(
      await rescore(s.eventId, (c) => {
        rule(c, 'click_flooding').params.clicks = 21;
      }),
    ).not.toContain('click_flooding');
  });

  it('click to sign-up too fast (cookie stuffing), but not a normal gap', async () => {
    const a = await partner();
    const fastClick = await prisma.click.create({
      data: { affiliateId: a.id, createdAt: at('2026-11-08', -5) },
    });
    const fast = await sale(a.referralCode, '2026-11-08', { attribution: { clickId: fastClick.id } });
    expect((await event(fast.eventId)).affiliateId).toBe(a.id);
    expect(await reasons(fast.eventId)).toContain('fast_conversion');
    const slowClick = await prisma.click.create({
      data: { affiliateId: a.id, createdAt: at('2026-11-08', -900) },
    });
    const slow = await sale(a.referralCode, '2026-11-08', { attribution: { clickId: slowClick.id } });
    expect(await reasons(slow.eventId)).not.toContain('fast_conversion');
  });

  it('many sign-ups from one device or IP', async () => {
    const a = await partner();
    const client = { deviceId: `dev-${run}`, ip: '198.51.100.123' };
    const first = await sale(a.referralCode, '2026-11-09', { client });
    expect(await reasons(first.eventId)).not.toContain('many_signups_one_device');
    await sale(a.referralCode, '2026-11-09', { client: { deviceId: client.deviceId } });
    const third = await sale(a.referralCode, '2026-11-09', { client });
    expect(await reasons(third.eventId)).toContain('many_signups_one_device');
  });

  it('country mismatch between the click, the sign-up and the payment', async () => {
    const a = await partner();
    const s = await sale(a.referralCode, '2026-11-10', {
      trader: { country: 'GB' },
      client: { country: 'ng' },
    });
    expect(await reasons(s.eventId)).toContain('country_mismatch');
    const same = await sale(a.referralCode, '2026-11-10', {
      trader: { country: 'GB' },
      client: { country: 'GB' },
    });
    expect(await reasons(same.eventId)).not.toContain('country_mismatch');
  });

  it('disposable email, from the built-in list and from staff’s own domains', async () => {
    const a = await partner();
    const s = await sale(a.referralCode, '2026-11-11', { trader: { email: `x${run}@mailinator.com` } });
    expect(await reasons(s.eventId)).toContain('disposable_email');
    const own = await sale(a.referralCode, '2026-11-11', { trader: { email: `y${run}@burner-${run}.test` } });
    expect(await reasons(own.eventId)).not.toContain('disposable_email');
    expect(
      await rescore(own.eventId, (c) => {
        rule(c, 'disposable_email').domains = [`burner-${run}.test`];
      }),
    ).toContain('disposable_email');
  });

  it('promo code leak: used from a country the partner’s links get no clicks from', async () => {
    const a = await partner();
    const code = `LEAK${run.toUpperCase()}`;
    await prisma.coupon.create({ data: { code, discountValue: 10, affiliateId: a.id, createdBy: a.userId } });
    coupons.push(code);
    await prisma.click.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({
        affiliateId: a.id,
        country: 'GB',
        createdAt: at('2026-11-12', -7200 - i),
      })),
    });
    const leak = await sale(a.referralCode, '2026-11-12', {
      trader: { country: 'NG' },
      attribution: { promoCode: code },
    });
    expect(
      (
        await prisma.trader.findFirstOrThrow({
          where: { platform: source, externalId: leak.trader.externalId },
        })
      ).attributionMethod,
    ).toBe('PROMO_CODE');
    expect(await reasons(leak.eventId)).toContain('promo_code_leak');
    const local = await sale(a.referralCode, '2026-11-12', {
      trader: { country: 'GB' },
      attribution: { promoCode: code },
    });
    expect(await reasons(local.eventId)).not.toContain('promo_code_leak');
  });

  it('refund rate and chargeback rate of the partner', async () => {
    const a = await partner();
    const sales = [];
    for (let i = 0; i < 4; i++) sales.push(await sale(a.referralCode, '2026-11-13'));
    for (const [i, type] of (['REFUND', 'CHARGEBACK'] as const).entries())
      await ingest({
        type,
        occurredAt: at('2026-11-13', 600 + i),
        trader: (sales[i] as { trader: Trader }).trader,
        amountCents: 10_000,
        currency: 'USD',
        orderId: (sales[i] as { order: string }).order,
      });
    const next = await sale(a.referralCode, '2026-11-13', { buyAt: at('2026-11-13', 900) });
    expect(await reasons(next.eventId)).not.toContain('refund_rate'); // under the 10 sales minimum
    const keys = await rescore(next.eventId, (c) => {
      rule(c, 'refund_rate').params.minSales = 5;
      rule(c, 'chargeback_rate').params.minSales = 5;
    });
    expect(keys).not.toContain('refund_rate'); // 1 in 5 = 20%, under 25%
    expect(keys).toContain('chargeback_rate'); // 1 in 5 = 20%, at least 3%
    expect(
      await rescore(next.eventId, (c) => {
        rule(c, 'refund_rate').params.minSales = 5;
        rule(c, 'refund_rate').params.percent = 20;
      }),
    ).toContain('refund_rate');
  });

  it('payout details shared with another partner', async () => {
    const a = await partner();
    const b = await partner();
    const method = await prisma.payoutMethodSetting.findUniqueOrThrow({
      where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'usdt_trc20' } },
    });
    const fp = paymentHash(`TSHARED${run}`, secret);
    for (const x of [a, b])
      await prisma.affiliatePayoutAccount.create({
        data: {
          verifiedAt: new Date(), // confirmed by email (FIN-4b)
          affiliateId: x.id,
          methodId: method.id,
          detailsEncrypted: 'test',
          detailsFingerprint: fp,
          preview: 'usdt',
        },
      });
    const s = await sale(a.referralCode, '2026-11-14');
    expect(await reasons(s.eventId)).toContain('shared_payout_details');
    const risk = await refreshPartnerRisk(prisma, b.id);
    expect(risk.reasons.map((r) => r.key)).toContain('shared_payout_details');
    expect(risk.reasons.find((r) => r.key === 'shared_payout_details')?.detail).toContain(a.referralCode);
  });

  it('a sudden spike in sales against the partner’s own history', async () => {
    const a = await partner();
    await sale(a.referralCode, '2026-10-20'); // one sale in the 30 days before
    const spike = [];
    for (let i = 0; i < 5; i++)
      spike.push(await sale(a.referralCode, '2026-11-15', { buyAt: at('2026-11-15', 60 + i) }));
    expect(await reasons((spike[4] as { eventId: string }).eventId)).toContain('sales_spike');
    expect(await reasons((spike[3] as { eventId: string }).eventId)).not.toContain('sales_spike'); // 4 < 5
  });

  it('a switched-off rule never fires, and the weight is what it adds', async () => {
    const a = await partner();
    const s = await sale(a.referralCode, '2026-11-16', { client: { proxy: true } });
    expect((await event(s.eventId)).riskScore).toBe(25);
    expect(
      await rescore(s.eventId, (c) => {
        rule(c, 'datacentre_ip').enabled = false;
      }),
    ).not.toContain('datacentre_ip');
    await rescore(s.eventId, (c) => {
      rule(c, 'datacentre_ip').weight = 33;
    });
    expect((await event(s.eventId)).riskScore).toBe(33);
  });
});

describe('the review hold (FRD-3)', () => {
  it('a flagged purchase earns nothing (no commission, postback or email) until approved', async () => {
    const a = await partner({}, { email: `hold.${run}@fb.test` });
    const pb = await prisma.postback.create({
      data: {
        affiliateId: a.id,
        trigger: 'PURCHASE',
        urlTemplate: 'https://example.com/pb?e={event}',
        secretEnc: 'pending',
      },
    });
    const postback = await prisma.postback.update({
      where: { id: pb.id },
      data: { secretEnc: encryptPostbackSecret(pb.id, newPostbackSecret()) },
    });
    const s = await sale(a.referralCode, '2026-11-17', { trader: { email: `hold.${run}+me@fb.test` } });
    const ev = await event(s.eventId);
    expect(ev.reviewStatus).toBe('PENDING');
    expect(ev.riskScore).toBeGreaterThanOrEqual(50);
    expect(await commissionsOf(s.eventId)).toHaveLength(0);
    expect(
      await prisma.postbackDelivery.count({ where: { postbackId: postback.id, eventId: s.eventId } }),
    ).toBe(0);
    const review = await prisma.fraudReview.findUniqueOrThrow({ where: { eventId: s.eventId } });
    expect(review).toMatchObject({ status: 'PENDING', heldFor: 'score', threshold: 50, affiliateId: a.id });

    const d = await decideReview(prisma, review.id, 'APPROVED', {
      note: 'Checked: a friend, not the partner',
    });
    expect(d).toMatchObject({ status: 'APPROVED', commissions: 1 });
    const made = await commissionsOf(s.eventId);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ amountCents: 1000, affiliateId: a.id });
    expect((await event(s.eventId)).reviewStatus).toBe('APPROVED');
    expect(
      await prisma.postbackDelivery.count({ where: { postbackId: postback.id, eventId: s.eventId } }),
    ).toBe(1);
    // Decided once only
    await expect(decideReview(prisma, review.id, 'REJECTED', { note: 'again' })).rejects.toBeInstanceOf(
      ReviewError,
    );
  });

  it('a rejected sale never earns, counts against the partner, and recalculation leaves it out', async () => {
    const a = await partner({}, { email: `rej.${run}@fb.test` });
    const s = await sale(a.referralCode, '2026-11-18', { trader: { email: `rej.${run}+1@fb.test` } });
    const review = await prisma.fraudReview.findUniqueOrThrow({ where: { eventId: s.eventId } });
    await decideReview(prisma, review.id, 'REJECTED', { note: 'Own account' });
    expect(await commissionsOf(s.eventId)).toHaveLength(0);
    expect((await prisma.fraudReview.findUniqueOrThrow({ where: { id: review.id } })).note).toBe(
      'Own account',
    );
    const risk = await refreshPartnerRisk(prisma, a.id);
    expect(risk.reasons.map((r) => r.key)).toContain('rejected_sales');
    const preview = await previewRecalculation(
      prisma,
      { brandId: DEFAULT_BRAND_ID, fromDate: day('2026-11-01'), affiliateId: a.id },
      null,
    );
    runs.push(preview.id);
    expect(preview.result.changes).toHaveLength(0);
  });

  it('a refund that comes while the sale waits is applied when it is approved', async () => {
    const a = await partner({}, { email: `ref.${run}@fb.test` });
    const s = await sale(a.referralCode, '2026-11-19', { trader: { email: `ref.${run}+1@fb.test` } });
    await ingest({
      type: 'REFUND',
      occurredAt: at('2026-11-19', 300),
      trader: s.trader,
      amountCents: 5_000,
      currency: 'USD',
      orderId: s.order,
    });
    expect(await commissionsOf(s.eventId)).toHaveLength(0);
    const review = await prisma.fraudReview.findUniqueOrThrow({ where: { eventId: s.eventId } });
    await decideReview(prisma, review.id, 'APPROVED');
    const [c] = await commissionsOf(s.eventId);
    expect(c).toMatchObject({ amountCents: 1000, reversedCents: 500 });
  });
});

describe('risk and trust levels (FRD-4)', () => {
  it('the review threshold follows the trust level', async () => {
    // The same self-referral (60 points): held for a standard partner, not for a trusted one
    const trusted = await partner({ trustLevel: 'TRUSTED' }, { email: `tr.${run}@fb.test` });
    const s = await sale(trusted.referralCode, '2026-11-20', { trader: { email: `tr.${run}+1@fb.test` } });
    expect((await event(s.eventId)).reviewStatus).toBeNull();
    expect(await commissionsOf(s.eventId)).toHaveLength(1);
    // A new partner is reviewed from 40: a VPN (25) and a throwaway email (20)
    const fresh = await partner({ trustLevel: 'NEW' });
    const n2 = await sale(fresh.referralCode, '2026-11-20', {
      trader: { email: `z${run}@yopmail.com` },
      client: { proxy: true },
    });
    expect(await event(n2.eventId)).toMatchObject({ riskScore: 45, reviewStatus: 'PENDING' });
  });

  it('every sale of a high-risk partner goes to review, and their commissions are held longer', async () => {
    const high = await partner({ riskLevel: 'HIGH', riskLevelLocked: true });
    const s = await sale(high.referralCode, '2026-11-21');
    expect(await event(s.eventId)).toMatchObject({ riskScore: 0, reviewStatus: 'PENDING' });
    const review = await prisma.fraudReview.findUniqueOrThrow({ where: { eventId: s.eventId } });
    expect(review.heldFor).toBe('high_risk_partner');
    await decideReview(prisma, review.id, 'APPROVED');
    const [c] = await commissionsOf(s.eventId);
    // 7 days' plan hold + 30 for high risk
    expect(c?.maturesAt?.toISOString()).toBe(
      new Date(at('2026-11-21', 60).getTime() + 37 * 86_400_000).toISOString(),
    );
    // A locked level stays whatever the score
    expect((await refreshPartnerRisk(prisma, high.id)).level).toBe('HIGH');
  });

  it('medium risk and trust add or take off hold days', async () => {
    const medium = await partner({ riskLevel: 'MEDIUM', riskLevelLocked: true, trustLevel: 'NEW' });
    const s = await sale(medium.referralCode, '2026-11-22');
    const [c] = await commissionsOf(s.eventId);
    // 7 + 7 (medium) + 7 (new)
    expect(c?.maturesAt?.toISOString()).toBe(
      new Date(at('2026-11-22', 60).getTime() + 21 * 86_400_000).toISOString(),
    );
  });

  it('a payment to a high-risk partner goes on hold instead of being approved', async () => {
    const a = await partner();
    const method = await prisma.payoutMethodSetting.findUniqueOrThrow({
      where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'usdt_trc20' } },
    });
    await prisma.affiliatePayoutAccount.create({
      data: {
        verifiedAt: new Date(), // confirmed by email (FIN-4b)
        affiliateId: a.id,
        methodId: method.id,
        detailsEncrypted: 'test',
        preview: 'usdt',
        isDefault: true,
      },
    });
    for (let i = 0; i < 6; i++) await sale(a.referralCode, '2026-10-01', { buyAt: at('2026-10-01', 60 + i) });
    await matureCommissions(prisma, { now: day('2026-11-01') });
    const c = await closeCycle(prisma, {
      brandId: DEFAULT_BRAND_ID,
      frequency: 'ADHOC',
      label: uid('cycle'),
      cutoff: day('2026-11-01'),
      affiliateIds: [a.id],
      now: day('2026-11-01'),
    });
    cycles.push(c.cycleId);
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { cycleId_affiliateId: { cycleId: c.cycleId, affiliateId: a.id } },
    });
    await prisma.affiliate.update({
      where: { id: a.id },
      data: { riskLevel: 'HIGH', riskLevelLocked: true },
    });
    const r = await approvePayment(prisma, payment.id);
    expect(r.status).toBe('ON_HOLD');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).holdReason).toContain(
      'high risk',
    );
    expect(await prisma.ledgerEntry.count({ where: { paymentId: payment.id } })).toBe(0);
  });

  it('the partner’s score adds their partner rules, half their sales’ average and rejected sales', async () => {
    const a = await partner();
    await sale(a.referralCode, '2026-11-23', { client: { proxy: true } }); // 25
    await sale(a.referralCode, '2026-11-23', { client: { proxy: true } }); // 25
    const risk = await refreshPartnerRisk(prisma, a.id, { now: day('2026-11-24') });
    expect(risk.reasons.find((r) => r.key === 'event_scores')?.points).toBe(13); // avg 25 / 2
    expect(risk.score).toBe(13);
    expect(risk.level).toBe('LOW');
  });
});
