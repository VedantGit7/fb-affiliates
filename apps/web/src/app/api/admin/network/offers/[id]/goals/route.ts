/** An offer's goals (NET-5): add one, with what the advertiser pays and what the partner gets (NET-4). */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { audit, bad, firstIssue, goalInput, presentGoal } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  if (!(await prisma.offer.findUnique({ where: { id }, select: { id: true } })))
    return bad('Offer not found', 404);
  const parsed = goalInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  if (await prisma.offerGoal.findFirst({ where: { offerId: id, key: parsed.data.key } }))
    return bad(`The offer has a goal “${parsed.data.key}” already`, 409);
  const row = await prisma.offerGoal.create({ data: { ...parsed.data, offerId: id } });
  await audit(request, 'network.goal.create', 'offer_goal', row.id, null, { offerId: id, ...parsed.data });
  return NextResponse.json({ goal: presentGoal(row) }, { status: 201 });
}
