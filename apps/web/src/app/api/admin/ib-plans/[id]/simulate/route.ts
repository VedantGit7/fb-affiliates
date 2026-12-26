/**
 * The IB trade simulator (SPEC IB-5): what sample trades would pay a partner and each master
 * above them under this plan's version in force at the date. Nothing is written.
 */
import { simulateIbTrades, TRADING_STAGES } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { badRequest } from '@/lib/ib-plans';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const money = z.number().min(0).max(1e13).nullish();
const schema = z
  .object({
    /** Partner ID or referral code: their masters are the levels above */
    affiliate: z.string().trim().min(1, 'choose a partner').max(64),
    at: z.coerce.date().optional(),
    trades: z
      .array(
        z
          .object({
            symbol: z.string().trim().toUpperCase().min(1).max(32),
            lots: z.number().min(0).max(100_000),
            volumeCents: money,
            spreadCents: money,
            feeCents: money,
            stage: z.enum(TRADING_STAGES).optional(),
            durationSeconds: z.number().int().min(0).max(31_536_000).optional(),
            traderCountry: z.string().trim().toUpperCase().length(2).nullish(),
            account: z.string().trim().max(32).optional(),
          })
          .strict(),
      )
      .min(1, 'add a trade')
      .max(100),
  })
  .strict();

export async function POST(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await context.params;
  const plan = await prisma.ibPlan.findFirst({
    where: { id, brandId: brandNow() },
    select: { id: true },
  });
  if (!plan) return NextResponse.json({ error: 'IB plan not found' }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const s = parsed.data;
  const affiliate = await prisma.affiliate.findFirst({
    where: {
      brandId: brandNow(),
      OR: [{ id: s.affiliate }, { referralCode: { equals: s.affiliate, mode: 'insensitive' } }],
    },
    select: { id: true },
  });
  if (!affiliate) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const outside = await denyOutOfScope(request, affiliate.id);
  if (outside) return outside;
  const result = await simulateIbTrades(prisma, {
    brandId: brandNow(),
    affiliateId: affiliate.id,
    planId: plan.id,
    at: s.at,
    trades: s.trades,
  });
  return NextResponse.json(result);
}
