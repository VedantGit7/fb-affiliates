/** End a plan assignment on a date (SPEC COM-5). It is kept as history, never deleted. */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { targetOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { assignmentInclude, presentAssignment } from '@/lib/plans';
import { prisma } from '@/lib/prisma';

const schema = z.object({ effectiveTo: z.coerce.date() }).strict();

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'effectiveTo must be a date' }, { status: 400 });
  const current = await prisma.planAssignment.findUnique({ where: { id } });
  if (!current) return NextResponse.json({ error: 'Assignment not found' }, { status: 404 });
  const outside = await targetOutOfScope(
    request,
    current.affiliateId ? 'affiliate' : current.campaignId ? 'campaign' : 'default',
    current.affiliateId ?? current.campaignId,
  );
  if (outside) return outside;
  const { effectiveTo } = parsed.data;
  if (effectiveTo <= current.effectiveFrom)
    return NextResponse.json({ error: 'The end must be after the start' }, { status: 400 });
  if (current.effectiveTo && current.effectiveTo <= new Date())
    return NextResponse.json({ error: 'The assignment has already ended' }, { status: 409 });
  const updated = await prisma.planAssignment.update({
    where: { id },
    data: { effectiveTo },
    include: assignmentInclude,
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'plan_assignment.end',
    objectType: 'plan_assignment',
    objectId: id,
    payload: { effectiveTo },
  });
  return NextResponse.json({ assignment: presentAssignment(updated) });
}
