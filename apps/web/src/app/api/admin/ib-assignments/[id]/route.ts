/**
 * One IB plan assignment (SPEC IB-4). PATCH ends it at a date (no earlier than its start);
 * DELETE removes one that has not started yet. plans.manage, within the data scope, audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { targetOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { badRequest, ibAssignmentInclude, presentIbAssignment } from '@/lib/ib-plans';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const endSchema = z.object({ effectiveTo: z.coerce.date() }).strict();

async function find(request: NextRequest, context: Ctx) {
  const { id } = await context.params;
  const a = await prisma.ibAssignment.findFirst({
    where: { id, brandId: brandNow() },
    include: ibAssignmentInclude,
  });
  if (!a) return { error: NextResponse.json({ error: 'IB assignment not found' }, { status: 404 }) };
  const target = a.campaignId
    ? 'campaign'
    : a.affiliateId
      ? 'affiliate'
      : a.partnerGroupId
        ? 'group'
        : 'default';
  const outside = await targetOutOfScope(request, target, a.campaignId ?? a.affiliateId ?? a.partnerGroupId);
  return outside ? { error: outside } : { a };
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const found = await find(request, context);
  if ('error' in found) return found.error;
  const { a } = found;
  const parsed = endSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const to = parsed.data.effectiveTo;
  if (to <= a.effectiveFrom)
    return NextResponse.json(
      { error: 'It must end after it starts (delete it if it has not started)' },
      { status: 400 },
    );
  if (a.effectiveTo && to > a.effectiveTo)
    return NextResponse.json(
      { error: 'It already ends earlier; make a new assignment instead' },
      { status: 409 },
    );
  const updated = await prisma.ibAssignment.update({
    where: { id: a.id },
    data: { effectiveTo: to },
    include: ibAssignmentInclude,
  });
  const staff = staffContext(request);
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'ib_assignment.end',
    objectType: 'ib_assignment',
    objectId: a.id,
    payload: { before: a.effectiveTo, after: to },
  });
  return NextResponse.json({ assignment: presentIbAssignment(updated) });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const found = await find(request, context);
  if ('error' in found) return found.error;
  const { a } = found;
  if (a.effectiveFrom <= new Date())
    return NextResponse.json(
      { error: 'It has started: end it instead, so its history stays' },
      { status: 409 },
    );
  await prisma.ibAssignment.delete({ where: { id: a.id } });
  const staff = staffContext(request);
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'ib_assignment.delete',
    objectType: 'ib_assignment',
    objectId: a.id,
    payload: { planId: a.planId, effectiveFrom: a.effectiveFrom },
  });
  return NextResponse.json({ ok: true });
}
