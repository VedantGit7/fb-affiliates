/** One partner's link analytics for staff: what the partner sees on their Links page (BEY-8). */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { linkAnalyticsResponse } from '@/lib/link-analytics';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const a = await prisma.affiliate.findUnique({ where: { id }, select: { id: true, brandId: true } });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  return linkAnalyticsResponse(request.nextUrl.searchParams, a);
}
