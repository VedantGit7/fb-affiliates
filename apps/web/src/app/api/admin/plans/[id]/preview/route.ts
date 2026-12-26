/**
 * What a CPC, formula or high-water-mark plan pays (or would pay) one partner for one period, and
 * what is already paid for it (SPEC COM-14, COM-19, COM-20). Nothing is written; the period may
 * still be running.
 */
import { previewPlanPeriod } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { targetOutOfScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { resolveTarget } from '@/lib/plans-db';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await params;
  const q = request.nextUrl.searchParams;
  const partner = q.get('affiliate')?.trim() ?? '';
  const period = q.get('period')?.trim() ?? '';
  if (!partner || !period)
    return NextResponse.json(
      { error: 'affiliate (ID or referral code) and period are needed' },
      { status: 400 },
    );
  const target = await resolveTarget('affiliate', partner);
  if ('error' in target) return NextResponse.json({ error: target.error }, { status: 404 });
  const outside = await targetOutOfScope(request, 'affiliate', target.id as string);
  if (outside) return outside;
  const r = await previewPlanPeriod(prisma, { planId: id, affiliateId: target.id as string, period });
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json({ preview: r });
}
