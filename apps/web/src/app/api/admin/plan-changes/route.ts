/** Plan changes waiting for a second person, and past ones (SPEC COM-13). */
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { presentRequest, requestInclude } from '@/lib/plan-changes';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const all = request.nextUrl.searchParams.get('status') === 'all';
  const rows = await prisma.planChangeRequest.findMany({
    where: { brandId: brandNow(), ...(!all && { status: 'PENDING' }) },
    include: requestInclude,
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const me = staffContext(request)?.userId ?? null;
  return NextResponse.json({ requests: rows.map((r) => presentRequest(r, me)) });
}
