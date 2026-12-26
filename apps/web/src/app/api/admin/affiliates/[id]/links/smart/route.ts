/**
 * The smart links one partner uses (TRK-11), for staff: their own, and the programme's, each with
 * that partner's results per page. To look at only: a partner's own are theirs to change.
 */
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { rangeFrom } from '@/lib/creatives';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { listSmartLinks } from '@/lib/smart-links';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const range = rangeFrom(request.nextUrl.searchParams, await reportTimeZone(prisma));
  if (!range) return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const a = await prisma.affiliate.findUnique({ where: { id }, select: { brandId: true } });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  return NextResponse.json({
    range,
    canEdit: false,
    smartLinks: await listSmartLinks(
      prisma,
      { brandId: a.brandId, OR: [{ affiliateId: null, isActive: true }, { affiliateId: id }] },
      { range, resultsFor: id },
    ),
  });
}
