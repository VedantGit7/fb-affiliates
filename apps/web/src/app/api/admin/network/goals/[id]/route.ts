/**
 * One goal: change its payouts (they apply to results from now on; results already booked keep
 * theirs), switch it off, or remove it if it has no results.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { audit, bad, firstIssue, goalInput, presentGoal } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.offerGoal.findUnique({ where: { id } });
  if (!before) return bad('Goal not found', 404);
  const parsed = goalInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const clash = await prisma.offerGoal.findFirst({
    where: { offerId: before.offerId, key: parsed.data.key, id: { not: id } },
  });
  if (clash) return bad(`The offer has a goal “${parsed.data.key}” already`, 409);
  if (parsed.data.key !== before.key && (await prisma.networkConversion.count({ where: { goalId: id } })))
    return bad('Advertisers send this key with their results already: add a new goal instead', 409);
  const row = await prisma.offerGoal.update({ where: { id }, data: parsed.data });
  await audit(request, 'network.goal.update', 'offer_goal', id, presentGoal(before), presentGoal(row));
  return NextResponse.json({ goal: presentGoal(row) });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.offerGoal.findUnique({ where: { id } });
  if (!before) return bad('Goal not found', 404);
  if (await prisma.networkConversion.count({ where: { goalId: id } }))
    return bad('This goal has results: switch it off instead', 409);
  await prisma.offerGoal.delete({ where: { id } });
  await audit(request, 'network.goal.delete', 'offer_goal', id, presentGoal(before), null);
  return NextResponse.json({ ok: true });
}
