/**
 * The P1 core data model against the real database (migration 0003): brands, traders,
 * products, events, plans, the append-only ledger, payout methods and accounts, connectors.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, Prisma } from '@fb/db';
import { PAYOUT_METHOD_KEYS } from '@fb/shared/payout-methods';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ledgerBalanceCents } from '../../src/lib/ledger';
import { createPayoutAccount, PayoutAccountError, readPayoutDetails } from '../../src/lib/payout-accounts';
import { cleanup, createTestUser, prisma } from '../helpers/db';

const tag = randomBytes(4).toString('hex');
const ext = (name: string) => `test-${tag}-${name}`;
let affiliateId: string;
let userId: string;

beforeAll(async () => {
  const { affiliate, user } = await createTestUser({ role: 'AFFILIATE' });
  affiliateId = affiliate!.id;
  userId = user.id;
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { externalId: { startsWith: `test-${tag}` } } });
  await prisma.trader.deleteMany({ where: { externalId: { startsWith: `test-${tag}` } } });
  await prisma.planAssignment.deleteMany({ where: { plan: { name: { startsWith: `test-${tag}` } } } });
  await prisma.commissionPlan.deleteMany({ where: { name: { startsWith: `test-${tag}` } } });
  await prisma.product.deleteMany({ where: { externalId: { startsWith: `test-${tag}` } } });
  await prisma.connector.deleteMany({ where: { name: { startsWith: `test-${tag}` } } });
  await cleanup();
});

/** The Postgres error code behind a failed query (e.g. 23514 check violation). */
async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as {
      code?: string;
      meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } };
      message?: string;
    };
    return (
      err.meta?.driverAdapterError?.cause?.originalCode ?? err.meta?.code ?? err.code ?? String(err.message)
    );
  }
  throw new Error('expected the query to fail');
}

describe('brands (ROL-4)', () => {
  it('has the default brand, and new and existing records belong to it', async () => {
    expect(await prisma.brand.findUnique({ where: { id: DEFAULT_BRAND_ID } })).toMatchObject({
      baseCurrency: 'USD',
    });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.brandId).toBe(DEFAULT_BRAND_ID);
    const legacy = await prisma.user.count({ where: { NOT: { brandId: DEFAULT_BRAND_ID } } });
    expect(legacy).toBe(0);
  });
});

describe('traders, products and events', () => {
  it('stores a trader once per platform ID and logs attribution changes', async () => {
    const trader = await prisma.trader.create({
      data: {
        platform: 'match_trader',
        externalId: ext('trader'),
        affiliateId,
        attributionMethod: 'REFERRAL_CODE',
        country: 'GB',
      },
    });
    expect(
      await pgError(prisma.trader.create({ data: { platform: 'match_trader', externalId: ext('trader') } })),
    ).toBe('23505');
    // The same ID on another platform is a different trader
    await prisma.trader.create({ data: { platform: 'events_api', externalId: ext('trader') } });
    // Platform keys are checked by the database
    expect(
      await pgError(prisma.trader.create({ data: { platform: 'Match Trader', externalId: ext('t2') } })),
    ).toBe('23514');
    await prisma.traderAttribution.create({
      data: { traderId: trader.id, toAffiliateId: affiliateId, method: 'REFERRAL_CODE' },
    });
    expect(await prisma.traderAttribution.count({ where: { traderId: trader.id } })).toBe(1);
  });

  it('accepts each event once per source, type and external ID (EVT-4)', async () => {
    const product = await prisma.product.create({
      data: {
        externalId: ext('100k'),
        name: '$100k 2-step',
        steps: 2,
        accountSize: 100_000,
        priceCents: 49_900,
      },
    });
    const base = {
      source: 'events_api',
      type: 'PURCHASE' as const,
      externalId: ext('order-1'),
      productId: product.id,
      amountCents: 49_900,
      currency: 'USD',
      fxRate: new Prisma.Decimal(1),
      netBaseCents: 49_900,
      occurredAt: new Date(),
    };
    const first = await prisma.platformEvent.create({ data: base });
    expect(first.status).toBe('RECEIVED');
    expect(await pgError(prisma.platformEvent.create({ data: base }))).toBe('23505');
    // Same ID from another source, or for another event type (a refund of that order), is a different event
    await prisma.platformEvent.create({ data: { ...base, source: 'match_trader' } });
    await prisma.platformEvent.create({ data: { ...base, type: 'REFUND', orderId: base.externalId } });
    // Unattributed events are kept (EVT-5)
    const orphan = await prisma.platformEvent.create({
      data: { ...base, externalId: ext('order-2'), traderExternalId: 'unknown', status: 'UNATTRIBUTED' },
    });
    expect(orphan.affiliateId).toBeNull();
  });

  it('refuses negative money and impossible products', async () => {
    const e = {
      source: 'events_api',
      type: 'PURCHASE' as const,
      externalId: ext('bad'),
      amountCents: -1,
      occurredAt: new Date(),
    };
    expect(await pgError(prisma.platformEvent.create({ data: e }))).toBe('23514');
    expect(
      await pgError(prisma.product.create({ data: { externalId: ext('bad'), name: 'x', priceCents: -5 } })),
    ).toBe('23514');
  });
});

describe('commission plans (COM-1..6)', () => {
  it('requires the rates each plan type needs, within range', async () => {
    const name = ext('plan');
    expect(await pgError(prisma.commissionPlan.create({ data: { name, type: 'CPA' } }))).toBe('23514');
    expect(
      await pgError(
        prisma.commissionPlan.create({
          data: {
            name,
            type: 'REVSHARE',
            revSharePercent: new Prisma.Decimal(120),
            revShareScope: 'ALL_PURCHASES',
          },
        }),
      ),
    ).toBe('23514');
    const hybrid = await prisma.commissionPlan.create({
      data: {
        name,
        type: 'HYBRID',
        cpaCents: 5_000,
        revSharePercent: new Prisma.Decimal('12.5'),
        revShareScope: 'FIRST_PURCHASE',
        productRules: { create: [{ productType: 'CHALLENGE', accountSize: 200_000, cpaCents: 15_000 }] },
      },
      include: { productRules: true },
    });
    expect(hybrid.revSharePercent?.toString()).toBe('12.5');
    expect(hybrid.productRules).toHaveLength(1);
  });

  it('assigns a plan to one target at a time, with a valid date window', async () => {
    const plan = await prisma.commissionPlan.create({
      data: { name: ext('cpa'), type: 'CPA', cpaCents: 7_500 },
    });
    const group = await prisma.partnerGroup.findFirst();
    await prisma.planAssignment.create({ data: { planId: plan.id, affiliateId } });
    await prisma.planAssignment.create({ data: { planId: plan.id } }); // brand-wide default
    if (group) {
      expect(
        await pgError(
          prisma.planAssignment.create({ data: { planId: plan.id, affiliateId, partnerGroupId: group.id } }),
        ),
      ).toBe('23514');
    }
    const now = new Date();
    expect(
      await pgError(
        prisma.planAssignment.create({
          data: {
            planId: plan.id,
            affiliateId,
            effectiveFrom: now,
            effectiveTo: new Date(now.getTime() - 1),
          },
        }),
      ),
    ).toBe('23514');
  });
});

describe('ledger (FIN-1)', () => {
  it('derives the balance from entries and enforces signs by type', async () => {
    await prisma.ledgerEntry.createMany({
      data: [
        { affiliateId, type: 'COMMISSION', amountBaseCents: 10_000 },
        { affiliateId, type: 'CLAWBACK', amountBaseCents: -2_500 },
        { affiliateId, type: 'ADJUSTMENT', amountBaseCents: -500, note: 'test' },
      ],
    });
    expect(await ledgerBalanceCents(affiliateId)).toBe(7_000);
    expect(
      await pgError(
        prisma.ledgerEntry.create({ data: { affiliateId, type: 'PAYMENT', amountBaseCents: 100 } }),
      ),
    ).toBe('23514');
    expect(
      await pgError(
        prisma.ledgerEntry.create({ data: { affiliateId, type: 'ADJUSTMENT', amountBaseCents: 0 } }),
      ),
    ).toBe('23514');
  });

  it('is append-only: entries cannot be changed or deleted', async () => {
    const entry = await prisma.ledgerEntry.findFirstOrThrow({ where: { affiliateId } });
    expect(
      await pgError(prisma.ledgerEntry.update({ where: { id: entry.id }, data: { amountBaseCents: 1 } })),
    ).toMatch(/23001|append-only/);
    expect(await pgError(prisma.ledgerEntry.delete({ where: { id: entry.id } }))).toMatch(
      /23001|append-only/,
    );
    expect(await pgError(prisma.$executeRawUnsafe('TRUNCATE ledger_entries'))).toMatch(/23001|append-only/);
    // An affiliate with ledger history cannot be deleted
    expect(await pgError(prisma.affiliate.delete({ where: { id: affiliateId } }))).toBe('23503'); // foreign key: restrict
    expect(await ledgerBalanceCents(affiliateId)).toBe(7_000);
  });
});

describe('payout methods and accounts (FIN-4, FIN-4b)', () => {
  it('has a setting for every launch method', async () => {
    const keys = (await prisma.payoutMethodSetting.findMany({ where: { brandId: DEFAULT_BRAND_ID } })).map(
      (m) => m.methodKey,
    );
    expect(keys.sort()).toEqual([...PAYOUT_METHOD_KEYS].sort());
  });

  it('stores details encrypted, shows a masked preview, and keeps one default', async () => {
    const address = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
    const made = await createPayoutAccount({ affiliateId, methodKey: 'usdt_trc20', details: { address } });
    const first = made.account;
    expect(first.isDefault).toBe(true);
    // The first account is trusted; it pays in the method's coin
    expect([made.confirmToken, first.currency, first.verifiedAt != null]).toEqual([null, 'USDT', true]);
    expect(first.preview).toBe('USDT (TRC-20) · TR…Lj6t');
    const raw = await prisma.$queryRaw<{ details_encrypted: string }[]>`
      SELECT details_encrypted FROM affiliate_payout_accounts WHERE id = ${first.id}`;
    expect(raw[0].details_encrypted).not.toContain(address);
    expect(readPayoutDetails(first)).toEqual({ address });

    const added = await createPayoutAccount({
      affiliateId,
      methodKey: 'paypal',
      details: { email: 'Partner@Example.com' },
      makeDefault: true,
      currency: 'usd',
    });
    const second = added.account;
    // A later one waits for the partner to confirm it from the email
    expect([typeof added.confirmToken, second.currency, second.verifiedAt]).toEqual(['string', 'USD', null]);
    await expect(
      createPayoutAccount({ affiliateId, methodKey: 'usdt_trc20', details: { address }, currency: 'USD' }),
    ).rejects.toThrow(/cannot pay in that currency/);
    const accounts = await prisma.affiliatePayoutAccount.findMany({ where: { affiliateId } });
    expect(accounts.filter((a) => a.isDefault).map((a) => a.id)).toEqual([second.id]);
    expect(readPayoutDetails(second)).toEqual({ email: 'partner@example.com' });

    // A ciphertext copied onto another affiliate's row does not decrypt there
    expect(() => readPayoutDetails({ ...first, affiliateId: 'someone-else' })).toThrow();
  });

  it('rejects bad details and disabled methods', async () => {
    const bad = createPayoutAccount({
      affiliateId,
      methodKey: 'bank_sepa',
      details: { accountHolder: 'X', iban: 'GB00' },
    });
    await expect(bad).rejects.toBeInstanceOf(PayoutAccountError);
    await expect(bad).rejects.toMatchObject({ fields: { iban: expect.any(String) } });
    await prisma.payoutMethodSetting.update({
      where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'rise' } },
      data: { enabled: false },
    });
    try {
      await expect(
        createPayoutAccount({ affiliateId, methodKey: 'rise', details: { email: 'a@b.co' } }),
      ).rejects.toThrow(/not available/);
    } finally {
      await prisma.payoutMethodSetting.update({
        where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'rise' } },
        data: { enabled: true },
      });
    }
  });
});

describe('connectors and sync runs (MTR-7, MTR-8)', () => {
  it('records sync runs per connector', async () => {
    const connector = await prisma.connector.create({
      data: {
        platform: 'match_trader',
        name: ext('mt'),
        environment: 'SIMULATOR',
        baseUrl: 'http://127.0.0.1:4010',
      },
    });
    expect(connector.status).toBe('PAUSED');
    const run = await prisma.syncRun.create({
      data: { connectorId: connector.id, kind: 'INCREMENTAL', triggeredBy: 'schedule' },
    });
    await prisma.syncRun.update({
      where: { id: run.id },
      data: { status: 'SUCCEEDED', finishedAt: new Date(), counts: { traders: { fetched: 3, created: 2 } } },
    });
    expect(await prisma.syncRun.count({ where: { connectorId: connector.id, status: 'SUCCEEDED' } })).toBe(1);
  });
});
