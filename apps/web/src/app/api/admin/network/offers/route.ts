/** Offers (NET-2): add one for an advertiser. It starts paused, with no goals yet. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { audit, bad, firstIssue, offerInput } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const parsed = offerInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const { monthlyBudget, landingPages, ...rest } = parsed.data;
  if (!(await prisma.advertiser.findUnique({ where: { id: rest.advertiserId }, select: { id: true } })))
    return bad('Pick one of the advertisers');
  if (rest.categoryId && !(await prisma.offerCategory.findUnique({ where: { id: rest.categoryId } })))
    return bad('Pick one of the categories');
  const row = await prisma.offer.create({
    data: {
      ...rest,
      monthlyBudgetCents: monthlyBudget ?? null,
      ...(landingPages && { landingPages: { create: landingPages } }),
    },
  });
  await audit(request, 'network.offer.create', 'offer', row.id, null, { ...rest, landingPages });
  return NextResponse.json({ offer: { id: row.id } }, { status: 201 });
}
