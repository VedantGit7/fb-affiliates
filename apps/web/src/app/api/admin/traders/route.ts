/** Traders (customers) for staff (SPEC ADM-7): filters, partner, attribution, purchases, refunds and commission. */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { listTraders, tradersQuery } from '@/lib/traders';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'referrals.view');
  if (denied) return denied;
  const parsed = tradersQuery.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid filter' }, { status: 400 });
  const list = await listTraders(prisma, parsed.data, await visibleAffiliateIds(request));
  return NextResponse.json({ ...list, page: parsed.data.page, pageSize: parsed.data.pageSize });
}
