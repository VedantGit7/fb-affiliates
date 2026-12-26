/**
 * Made-up decided sales for the learned fraud score (step 4.15, BEY-11), in the default brand:
 * fraud-like sales (bought minutes after the click, from another country, through a young
 * partner) that staff rejected, and clean ones they approved. remove() takes them away again.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, Prisma } from '@fb/db';
import { prisma } from './db';

const DAY = 86_400_000;

export async function seedDecidedSales(count: number, tag: string) {
  const brandId = DEFAULT_BRAND_ID;
  const users: string[] = [];
  const affiliates: string[] = [];
  const events: string[] = [];
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const t0 = new Date('2026-05-01T12:00:00Z');
  for (const age of [3, 3, 500, 500]) {
    const u = await prisma.user.create({
      data: {
        email: `learned.${tag}.${users.length}@fb.test`,
        name: `Learned ${tag} ${users.length}`,
        role: 'AFFILIATE',
        status: 'ACTIVE',
      },
    });
    users.push(u.id);
    const a = await prisma.affiliate.create({
      data: {
        brandId,
        userId: u.id,
        status: 'ACTIVE',
        referralCode: `LW${randomBytes(4).toString('hex')}`,
        createdAt: new Date(t0.getTime() - age * DAY),
      },
    });
    affiliates.push(a.id);
  }
  for (let i = 0; i < count; i++) {
    const risky = i % 2 === 0;
    const at = new Date(t0.getTime() + i * 3_600_000);
    const affiliateId = affiliates[(risky ? 0 : 2) + (i % 4 < 2 ? 0 : 1)] as string;
    const click = await prisma.click.create({
      data: {
        brandId,
        affiliateId,
        country: risky && rnd() < 0.8 ? 'NG' : 'GB',
        createdAt: new Date(at.getTime() - (risky ? (2 + rnd() * 15) * 60_000 : (1 + rnd() * 6) * DAY)),
      },
    });
    const trader = await prisma.trader.create({
      data: {
        brandId,
        platform: `learned_${tag}`,
        externalId: `tr-${tag}-${i}`,
        country: 'GB',
        affiliateId,
        clickId: click.id,
        signedUpAt: new Date(at.getTime() - (risky ? 60_000 * (1 + rnd() * 5) : DAY * (1 + rnd() * 3))),
      },
    });
    const fired = rnd() < 0.4;
    const reasons = fired
      ? [{ key: 'fast_conversion', label: 'Fast conversion', points: 30, detail: 'made up' }]
      : [];
    const ev = await prisma.platformEvent.create({
      data: {
        brandId,
        source: `learned_${tag}`,
        type: 'PURCHASE',
        externalId: `ord-${tag}-${i}`,
        traderId: trader.id,
        affiliateId,
        occurredAt: at,
        status: 'PROCESSED',
        netBaseCents: Math.round(5000 + rnd() * 40_000),
        isFirstPurchase: true,
        riskScore: fired ? 30 : 0,
        riskReasons: reasons as unknown as Prisma.InputJsonArray,
        reviewStatus: risky ? 'REJECTED' : 'APPROVED',
      },
    });
    events.push(ev.id);
    await prisma.fraudReview.create({
      data: {
        brandId,
        eventId: ev.id,
        affiliateId,
        score: fired ? 30 : 0,
        heldFor: 'score',
        threshold: 30,
        status: risky ? 'REJECTED' : 'APPROVED',
        decidedAt: new Date(at.getTime() + DAY),
      },
    });
  }
  return {
    affiliates,
    events,
    async remove() {
      await prisma.fraudReview.deleteMany({ where: { affiliateId: { in: affiliates } } });
      await prisma.platformEvent.deleteMany({ where: { affiliateId: { in: affiliates } } });
      await prisma.trader.deleteMany({ where: { affiliateId: { in: affiliates } } });
      await prisma.click.deleteMany({ where: { affiliateId: { in: affiliates } } });
      await prisma.affiliate.deleteMany({ where: { id: { in: affiliates } } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
    },
  };
}

/** The default brand's learned score as it was, to put back after a test */
export async function keepLearned() {
  const brandId = DEFAULT_BRAND_ID;
  const row = await prisma.learnedFraudSettings.findUnique({ where: { brandId } });
  const models = (await prisma.fraudModel.findMany({ where: { brandId }, select: { id: true } })).map(
    (m) => m.id,
  );
  return async () => {
    if (row) {
      const { id: _id, brandId: _b, updatedAt: _u, ...data } = row;
      await prisma.learnedFraudSettings.update({ where: { brandId }, data });
    } else await prisma.learnedFraudSettings.deleteMany({ where: { brandId } });
    await prisma.platformEvent.updateMany({
      where: { brandId, learnedModelId: { notIn: models.length ? models : ['-'] } },
      data: { learnedModelId: null, learnedScore: null, learnedReasons: Prisma.DbNull },
    });
    await prisma.fraudModel.deleteMany({ where: { brandId, id: { notIn: models } } });
  };
}
