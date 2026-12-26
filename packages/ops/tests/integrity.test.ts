/**
 * The ledger's second side and the check that everything adds up (BEY-4), against the real
 * database: what each kind of movement books, and that a row changed by hand is reported.
 */
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimIntegrityRun,
  type IntegrityKey,
  ledgerAccounts,
  runDueIntegrityChecks,
  runIntegrityCheck,
} from '../src';
import { byHand, prisma, removeBrand, testBrand } from './helpers';

let brandId = '';
let p1: Awaited<ReturnType<typeof testBrand>>['partners'][number];
let p2: typeof p1;

const posted = async (entryId: string) =>
  Object.fromEntries(
    (await prisma.ledgerPosting.findMany({ where: { entryId } })).map((p) => [p.account, p.amountBaseCents]),
  );
const check = async (key: IntegrityKey) => {
  const r = await runIntegrityCheck(prisma, brandId, { only: [key] });
  const one = r.results.find((x) => x.key === key);
  if (!one) throw new Error('no result');
  return { ...one, status: r.status };
};
const commission = (affiliateId: string, amountCents: number, status: 'APPROVED' | 'PENDING' = 'APPROVED') =>
  prisma.commission.create({ data: { brandId, affiliateId, amountCents, rate: 10, status } });
const earn = async (affiliateId: string, cents: number) => {
  const c = await commission(affiliateId, cents);
  return prisma.ledgerEntry.create({
    data: { brandId, affiliateId, type: 'COMMISSION', amountBaseCents: cents, commissionId: c.id },
  });
};
async function payment(
  affiliateId: string,
  label: string,
  parts: { cents: number; fee: number; by: string }[],
) {
  const total = parts.reduce((n, x) => n + x.cents, 0);
  const cycle = await prisma.paymentCycle.create({
    data: { brandId, frequency: 'MONTHLY', label, cutoff: new Date() },
  });
  return prisma.payment.create({
    data: {
      brandId,
      cycleId: cycle.id,
      affiliateId,
      status: 'PAID',
      amountBaseCents: total,
      amountPayoutCents: total,
      methodKey: 'bank',
      payoutCurrency: 'USD',
      approvedAt: new Date(),
      paidAt: new Date(),
      parts: {
        create: parts.map((x, i) => ({
          position: i + 1,
          methodKey: 'bank',
          accountPreview: '••1',
          percent: 100 / parts.length,
          amountBaseCents: x.cents,
          feeCents: x.fee,
          feePaidBy: x.by,
          payoutCurrency: 'USD',
          fxRate: 1,
          amountPayoutCents: x.cents - (x.by === 'affiliate' ? x.fee : 0),
          status: 'PAID' as const,
          paidAt: new Date(),
        })),
      },
    },
    include: { parts: { orderBy: { position: 'asc' } } },
  });
}

beforeAll(async () => {
  const t = await testBrand('money');
  brandId = t.brandId;
  [p1, p2] = t.partners;
});
afterAll(async () => {
  await removeBrand(brandId);
  await prisma.$disconnect();
});

describe('the second side of a movement', () => {
  it('is written by the database for every kind, and each adds up to zero', async () => {
    const earned = await earn(p1.id, 10_000);
    expect(await posted(earned.id)).toEqual({ OWED_TO_PARTNERS: -10_000, COMMISSION_COST: 10_000 });

    const gift = await prisma.ledgerEntry.create({
      data: { brandId, affiliateId: p1.id, type: 'ADJUSTMENT', amountBaseCents: -500, note: 'Correction' },
    });
    expect(await posted(gift.id)).toEqual({ OWED_TO_PARTNERS: 500, ADJUSTMENT_COST: -500 });

    const paid = await payment(p1.id, 'one', [
      { cents: 4_000, fee: 100, by: 'affiliate' },
      { cents: 4_000, fee: 150, by: 'company' },
    ]);
    const entry = (n: number, type: 'PAYMENT' | 'PAYMENT_CANCELLED') =>
      prisma.ledgerEntry.create({
        data: {
          brandId,
          affiliateId: p1.id,
          type,
          amountBaseCents: type === 'PAYMENT' ? -4_000 : 4_000,
          paymentId: paid.id,
          paymentPartId: paid.parts[n].id,
        },
      });
    // The partner bore the fee: 40.00 off the balance, 39.00 to them, 1.00 to the bank
    expect(await posted((await entry(0, 'PAYMENT')).id)).toEqual({
      OWED_TO_PARTNERS: 4_000,
      PAID_TO_PARTNERS: -3_900,
      FEES_PAID: -100,
    });
    // We bore it: a cost of our own
    expect(await posted((await entry(1, 'PAYMENT')).id)).toEqual({
      OWED_TO_PARTNERS: 4_000,
      PAID_TO_PARTNERS: -4_000,
      FEES_PAID: -150,
      FEE_COST: 150,
    });
    // Sent back, then sent again: both books return to where they were
    const before = await ledgerAccounts(prisma, brandId);
    expect(await posted((await entry(1, 'PAYMENT_CANCELLED')).id)).toEqual({
      OWED_TO_PARTNERS: -4_000,
      PAID_TO_PARTNERS: 4_000,
      FEES_PAID: 150,
      FEE_COST: -150,
    });
    await entry(1, 'PAYMENT');
    const after = await ledgerAccounts(prisma, brandId);
    expect(after).toEqual(before);
    expect(Object.values(after).reduce((a, b) => a + (b ?? 0), 0)).toBe(0);
    expect(after.OWED_TO_PARTNERS).toBe(-1_500); // 100 - 5 - 80
  });

  it('cannot be changed, removed or left unequal', async () => {
    const [row] = await prisma.ledgerPosting.findMany({ where: { brandId }, take: 1 });
    await expect(
      prisma.ledgerPosting.update({ where: { id: row.id }, data: { amountBaseCents: 1 } }),
    ).rejects.toThrow();
    await expect(prisma.ledgerPosting.delete({ where: { id: row.id } })).rejects.toThrow();
    await expect(
      prisma.ledgerPosting.create({
        data: {
          brandId,
          entryId: `made-up-${brandId}`,
          affiliateId: p1.id,
          account: 'FEE_COST',
          amountBaseCents: 5,
        },
      }),
    ).rejects.toThrow();
  });
});

describe('the check', () => {
  it('finds nothing when everything adds up', async () => {
    const r = await runIntegrityCheck(prisma, brandId);
    expect(r.results.flatMap((x) => x.rows)).toEqual([]);
    expect(r).toMatchObject({ status: 'OK', differences: 0 });
    expect(r.results.map((x) => x.key)).toEqual([
      'two_sides',
      'balances',
      'commissions',
      'payments',
      'daily_totals',
    ]);
    expect(await prisma.integrityCheck.findUnique({ where: { id: r.id } })).toMatchObject({ status: 'OK' });
  });

  it('reports an amount changed by hand, with the partner and both numbers', async () => {
    const e = await earn(p2.id, 2_000);
    await byHand(`UPDATE ledger_entries SET amount_base_cents = 9000 WHERE id = '${e.id}'`);
    const r = await runIntegrityCheck(prisma, brandId, { only: ['two_sides', 'balances', 'commissions'] });
    expect(r.status).toBe('DIFFERENT');
    expect(r.differences).toBe(3);
    expect(r.results[0].rows).toEqual([
      expect.objectContaining({
        ref: e.id,
        partner: p2.code,
        partnerId: p2.id,
        expected: 2_000,
        found: 9_000,
      }),
    ]);
    expect(r.results[1].rows).toEqual([
      expect.objectContaining({ partnerId: p2.id, expected: 2_000, found: 9_000 }),
    ]);
    expect(r.results[2].rows).toEqual([
      expect.objectContaining({ ref: e.commissionId, expected: 2_000, found: 9_000 }),
    ]);
    await byHand(`UPDATE ledger_entries SET amount_base_cents = 2000 WHERE id = '${e.id}'`);
    expect((await check('two_sides')).ok).toBe(true);
  });

  it('reports money moved to another partner, although every sum still fits', async () => {
    const e = await earn(p2.id, 700);
    await byHand(`UPDATE ledger_entries SET affiliate_id = '${p1.id}' WHERE id = '${e.id}'`);
    expect((await check('two_sides')).rows).toEqual([
      expect.objectContaining({ ref: e.id, what: expect.stringContaining('changed after it was written') }),
    ]);
    expect((await check('balances')).found).toBe(2);
    await byHand(`UPDATE ledger_entries SET affiliate_id = '${p2.id}' WHERE id = '${e.id}'`);
  });

  it('reports a movement deleted by hand, and one without its second side', async () => {
    const gone = await earn(p2.id, 300);
    await byHand(`DELETE FROM ledger_entries WHERE id = '${gone.id}'`);
    expect((await check('two_sides')).rows).toEqual([
      expect.objectContaining({ ref: gone.id, what: expect.stringContaining('deleted'), expected: 300 }),
    ]);
    expect((await check('commissions')).rows).toEqual([
      expect.objectContaining({ ref: gone.commissionId, expected: 300, found: 0 }),
    ]);
    await byHand(`DELETE FROM ledger_postings WHERE entry_id = '${gone.id}'`);
    await prisma.commission.delete({ where: { id: gone.commissionId as string } });

    const bare = await earn(p2.id, 400);
    await byHand(`DELETE FROM ledger_postings WHERE entry_id = '${bare.id}'`);
    expect((await check('two_sides')).rows).toEqual([
      expect.objectContaining({ ref: bare.id, what: expect.stringContaining('no second side') }),
    ]);
    await byHand(`DELETE FROM ledger_entries WHERE id = '${bare.id}'`);
    await prisma.commission.delete({ where: { id: bare.commissionId as string } });
  });

  it('reports an approved commission that never reached the ledger, not one that is waiting', async () => {
    await commission(p1.id, 900, 'PENDING');
    const lost = await commission(p1.id, 800);
    expect((await check('commissions')).rows).toEqual([
      expect.objectContaining({ ref: lost.id, expected: 800, found: 0, partner: p1.code }),
    ]);
    await prisma.commission.delete({ where: { id: lost.id } });
  });

  it('reports a payment that differs from its ledger entries, its parts or its invoice', async () => {
    const paid = await payment(p2.id, 'two', [{ cents: 1_000, fee: 0, by: 'company' }]);
    expect((await check('payments')).rows).toEqual([
      expect.objectContaining({ ref: paid.id, expected: 1_000, found: 0 }),
    ]);
    await prisma.ledgerEntry.create({
      data: {
        brandId,
        affiliateId: p2.id,
        type: 'PAYMENT',
        amountBaseCents: -1_000,
        paymentId: paid.id,
        paymentPartId: paid.parts[0].id,
      },
    });
    expect((await check('payments')).ok).toBe(true);

    await prisma.payment.update({ where: { id: paid.id }, data: { amountBaseCents: 1_200 } });
    expect((await check('payments')).rows).toEqual([
      expect.objectContaining({ ref: paid.id, what: expect.stringContaining('parts'), expected: 1_200 }),
    ]);
    await prisma.payment.update({ where: { id: paid.id }, data: { amountBaseCents: 1_000 } });

    const invoice = await prisma.invoice.create({
      data: {
        brandId,
        number: 'T-1',
        paymentId: paid.id,
        affiliateId: p2.id,
        currency: 'USD',
        amountBaseCents: 990,
        period: 'two',
        issuedAt: new Date(),
      },
    });
    expect((await check('payments')).rows).toEqual([
      expect.objectContaining({ what: expect.stringContaining('invoice'), expected: 1_000, found: 990 }),
    ]);
    await prisma.invoice.delete({ where: { id: invoice.id } });
  });

  it('reports a wrong report total with its day, and adds that day up again', async () => {
    const createdAt = new Date('2026-01-15T10:00:00Z');
    await prisma.click.createMany({
      data: [1, 2, 3].map(() => ({ brandId, affiliateId: p1.id, createdAt })),
    });
    await refreshDailyStats(prisma, { range: { from: '2026-01-15', to: '2026-01-16' } });
    expect((await check('daily_totals')).ok).toBe(true);
    const changed = await prisma.dailyStat.updateMany({
      where: { brandId, day: new Date('2026-01-15T00:00:00Z') },
      data: { clicks: 50 },
    });
    expect(changed.count).toBe(1);
    const r = await check('daily_totals');
    expect(r.status).toBe('DIFFERENT');
    expect(r.rows).toEqual([
      expect.objectContaining({ ref: '2026-01-15', expected: 3, found: 50, unit: 'count', fixed: true }),
    ]);
    expect((await check('daily_totals')).ok).toBe(true);
  }, 120_000);
});

describe('when it runs', () => {
  it('once a night after its hour, one at a time, and again an hour after it failed', async () => {
    const at = (h: number) => new Date(Date.UTC(2031, 0, 10, h));
    const mine = async (r: Promise<{ id: string }[]>) => {
      const ids = (await r).map((x) => x.id);
      return prisma.integrityCheck.count({ where: { id: { in: ids }, brandId } });
    };
    // Other brands are kept out by their own finished runs, so only claim for this one
    const claim = (now: Date, notSince = at(1)) =>
      claimIntegrityRun(prisma, brandId, { by: 'schedule', now, notSince });
    expect(await mine(runDueIntegrityChecks(prisma, { hourUtc: 1, now: at(0) }))).toBe(0);
    const id = await claim(at(1));
    expect(id).toBeTruthy();
    expect(await claim(at(1))).toBeNull(); // running
    expect(await claimIntegrityRun(prisma, brandId, { by: 'someone', now: at(1) })).toBeNull();
    await prisma.integrityCheck.update({ where: { id: id as string }, data: { status: 'OK' } });
    expect(await claim(at(5))).toBeNull(); // done tonight
    await prisma.integrityCheck.update({ where: { id: id as string }, data: { status: 'FAILED' } });
    expect(await claim(new Date(at(1).getTime() + 30 * 60_000))).toBeNull();
    const again = await claim(at(3));
    expect(again).toBeTruthy();
    // A program that died in the middle does not block the check for ever
    const next = await claim(at(6));
    expect(next).toBeTruthy();
    expect(await prisma.integrityCheck.findUnique({ where: { id: again as string } })).toMatchObject({
      status: 'FAILED',
    });
  });
});
