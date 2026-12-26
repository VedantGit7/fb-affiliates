/** Loyalty plans (SPEC GAM-1): the list with what the form needs, and a new plan (a draft). */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { offeredLanguages } from '@/lib/languages';
import { createPlan, loyaltyErrorResponse, loyaltyInclude, presentPlan, presentPlans } from '@/lib/loyalty';
import { requirePermission, staffContext } from '@/lib/permissions';
import { approvalRequired } from '@/lib/plan-changes';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const [rows, groups, commissionPlans, languages, secondPerson] = await Promise.all([
    prisma.loyaltyPlan.findMany({
      where: { brandId },
      include: loyaltyInclude,
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      take: 100,
    }),
    prisma.partnerGroup.findMany({
      where: { brandId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.commissionPlan.findMany({
      where: { brandId, status: 'ACTIVE' },
      select: { id: true, name: true, type: true },
      orderBy: { name: 'asc' },
    }),
    offeredLanguages(),
    approvalRequired(),
  ]);
  return NextResponse.json({
    plans: await presentPlans(rows),
    groups,
    commissionPlans,
    languages,
    secondPerson,
  });
}

const createSchema = z
  .object({ name: z.string().trim().min(2).max(80).optional(), copyOf: z.string().max(60).nullish() })
  .strict();

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const brandId = currentBrandId(request);
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  try {
    const id = await createPlan({ brandId, by: staff?.userId ?? null, ...parsed.data });
    const plan = await presentPlan(id, brandId);
    await logAuditAction({
      request,
      action: 'loyalty.create',
      objectType: 'loyalty_plan',
      objectId: id,
      payload: { name: plan?.name, copyOf: parsed.data.copyOf ?? null },
    });
    return NextResponse.json({ plan }, { status: 201 });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}
