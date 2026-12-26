/**
 * Lead distributions (LEAD-3): the list, and a new one. Each routes the leads of the offers set to
 * use it, by its rules. Audited.
 */
import type { Prisma } from '@fb/db';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import {
  distributionInput,
  distributionProblem,
  distributionView,
  routeTargets,
} from '@/lib/lead-distribution';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { can, requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const brandId = brandNow();
  const list = await prisma.leadDistribution.findMany({
    where: { brandId },
    orderBy: { name: 'asc' },
    select: { id: true },
  });
  const now = new Date();
  const distributions = [];
  for (const d of list) distributions.push(await distributionView(d.id, now));
  return NextResponse.json({
    distributions,
    targets: await routeTargets(brandId),
    canManage: can(request, 'leads.manage'),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'leads.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const parsed = distributionInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const v = parsed.data;
  const brandId = brandNow();
  const checked = await distributionProblem(v, brandId);
  if ('problem' in checked) return bad(checked.problem as string);
  const d = await prisma.$transaction(async (tx) => {
    const d = await tx.leadDistribution.create({
      data: {
        brandId,
        name: v.name,
        whenNobody: v.whenNobody,
        waitHours: v.waitHours,
        refuseNoRoute: v.refuseNoRoute,
        texts: (v.texts ?? {}) as Prisma.InputJsonObject,
      },
    });
    for (const [i, r] of checked.routes.entries()) {
      const { id: _id, schedule, ...rest } = r;
      await tx.leadRoute.create({
        data: {
          ...rest,
          brandId,
          distributionId: d.id,
          position: i,
          schedule: (schedule ?? undefined) as Prisma.InputJsonObject | undefined,
        },
      });
    }
    return d;
  });
  const view = await distributionView(d.id);
  await audit(request, 'leads.distribution_created', 'LEAD_DISTRIBUTION', d.id, null, view);
  return NextResponse.json(view, { status: 201 });
}
