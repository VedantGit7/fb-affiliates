/**
 * The commission simulator (SPEC COM-15): what a sample sale, stage passed or trader payout would
 * earn each partner in the chain under the plans in force, with running boosts and the partner's
 * tier so far this period, and the overrides of every master above them (MT-2, MT-3) with the
 * chain's total. Nothing is written.
 */
import { SIMULATED_EVENTS, simulate } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { optionalCountry } from '@/lib/country-input';
import { requirePermission } from '@/lib/permissions';
import { resolveTarget } from '@/lib/plans-db';
import { prisma } from '@/lib/prisma';

const schema = z
  .object({
    /** ID or referral code */
    affiliate: z.string().trim().min(1).max(64),
    type: z.enum(SIMULATED_EVENTS),
    amountCents: z.coerce.number().int().min(0).max(100_000_000),
    feeCents: z.coerce.number().int().min(0).max(100_000_000).nullish(),
    productId: z.string().min(1).max(64).nullish(),
    isFirstPurchase: z.boolean().default(true),
    traderCountry: optionalCountry.optional(),
    stage: z.enum(['PHASE_1', 'PHASE_2', 'FUNDED']).nullish(),
    at: z.coerce.date().nullish(),
  })
  .strict();

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  const p = parsed.data;
  const target = await resolveTarget('affiliate', p.affiliate);
  if ('error' in target) return NextResponse.json({ error: target.error }, { status: 404 });
  if (p.productId) {
    const product = await prisma.product.count({ where: { id: p.productId, brandId: brandNow() } });
    if (!product) return NextResponse.json({ error: 'unknown product' }, { status: 400 });
  }
  const result = await simulate(prisma, {
    brandId: brandNow(),
    affiliateId: target.id as string,
    type: p.type,
    amountCents: p.amountCents,
    feeCents: p.feeCents ?? null,
    productId: p.productId ?? null,
    isFirstPurchase: p.isFirstPurchase,
    traderCountry: p.traderCountry ?? null,
    stage: p.stage ?? null,
    at: p.at ?? undefined,
  });
  const affiliates = await prisma.affiliate.findMany({
    where: { id: { in: result.chain.map((c) => c.affiliateId) } },
    select: { id: true, referralCode: true, user: { select: { name: true } } },
  });
  return NextResponse.json({
    chain: result.chain.map((c) => {
      const a = affiliates.find((x) => x.id === c.affiliateId);
      return { ...c, affiliate: { referralCode: a?.referralCode ?? null, name: a?.user.name ?? null } };
    }),
    totalCents: result.totalCents,
    overridesCents: result.overridesCents,
    warning: result.warning,
  });
}
