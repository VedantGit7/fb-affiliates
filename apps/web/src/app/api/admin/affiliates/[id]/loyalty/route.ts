/** A partner's loyalty level, progress and what it paid (SPEC GAM-1), for the partner's page. */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { currentBrandId } from '@/lib/current-brand';
import { partnerLoyalty } from '@/lib/loyalty';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await params;
  const hidden = await denyOutOfScope(request, id);
  if (hidden) return hidden;
  const loyalty = await partnerLoyalty(id, currentBrandId(request));
  const open = loyalty
    ? await prisma.loyaltyStanding.findFirst({
        where: { affiliateId: id, planId: loyalty.planId, toAt: null },
        select: { note: true, cause: true, createdBy: { select: { name: true } } },
      })
    : null;
  return NextResponse.json({
    loyalty,
    standing: open && { note: open.note, cause: open.cause, by: open.createdBy?.name ?? null },
  });
}
