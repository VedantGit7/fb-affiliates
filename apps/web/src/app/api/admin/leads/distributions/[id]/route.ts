/**
 * One lead distribution (LEAD-3): its rules with today's counts; change it (the rules are replaced
 * by the list sent, in that order); delete it when no offer uses it. Audited.
 */
import { Prisma } from '@fb/db';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { distributionInput, distributionProblem, distributionView } from '@/lib/lead-distribution';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const view = await distributionView(id);
  if (!view) return bad('Distribution not found', 404);
  return NextResponse.json(view);
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await distributionView(id);
  const current = await prisma.leadDistribution.findUnique({ where: { id }, select: { brandId: true } });
  if (!before || !current) return bad('Distribution not found', 404);
  const parsed = distributionInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const v = parsed.data;
  const checked = await distributionProblem(v, current.brandId);
  if ('problem' in checked) return bad(checked.problem as string);
  const keep = new Set(checked.routes.map((r) => r.id).filter(Boolean) as string[]);
  const unknown = [...keep].find((rid) => !before.routes.some((r) => r.id === rid));
  if (unknown) return bad('A rule is not part of this distribution');
  await prisma.$transaction(async (tx) => {
    await tx.leadDistribution.update({
      where: { id },
      data: {
        name: v.name,
        whenNobody: v.whenNobody,
        waitHours: v.waitHours,
        refuseNoRoute: v.refuseNoRoute,
        texts: (v.texts ?? {}) as Prisma.InputJsonObject,
      },
    });
    // Rules taken out are deleted; leads they hold keep their offer and are sent as before
    await tx.leadRoute.deleteMany({ where: { distributionId: id, id: { notIn: [...keep] } } });
    for (const [i, r] of checked.routes.entries()) {
      const { id: rid, schedule, ...rest } = r;
      const data = {
        ...rest,
        position: i,
        schedule:
          schedule === null || schedule === undefined ? Prisma.DbNull : (schedule as Prisma.InputJsonObject),
      };
      if (rid) await tx.leadRoute.update({ where: { id: rid }, data });
      else await tx.leadRoute.create({ data: { ...data, brandId: current.brandId, distributionId: id } });
    }
  });
  const after = await distributionView(id);
  await audit(request, 'leads.distribution_changed', 'LEAD_DISTRIBUTION', id, before, after);
  return NextResponse.json(after);
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await distributionView(id);
  if (!before) return bad('Distribution not found', 404);
  if (before.usedBy.length)
    return bad(`Offers route their leads by it: ${before.usedBy.map((o) => o.name).join(', ')}`, 409);
  const waiting = await prisma.lead.count({
    where: { distributionId: id, state: { in: ['QUEUED', 'SENDING'] }, routeId: null },
  });
  if (waiting) return bad(`${waiting} leads are waiting to be routed by it`, 409);
  await prisma.leadDistribution.delete({ where: { id } });
  await audit(request, 'leads.distribution_deleted', 'LEAD_DISTRIBUTION', id, before, null);
  return NextResponse.json({ ok: true });
}
