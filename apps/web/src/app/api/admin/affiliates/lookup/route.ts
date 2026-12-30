/**
 * Partner search for pickers (e.g. choosing a master): up to 20 partners of every status whose
 * name, email or referral code contains `q` (the newest first when `q` is empty), within the
 * caller's data scope. `exclude` leaves one partner out (a partner is never their own master).
 * Light on purpose: no figures, so it answers at every keystroke.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const q = request.nextUrl.searchParams.get('q')?.trim().slice(0, 100) ?? '';
  const exclude = request.nextUrl.searchParams.get('exclude')?.slice(0, 40) || null;
  const visible = await visibleAffiliateIds(request);
  const rows = await prisma.affiliate.findMany({
    where: {
      ...(visible && { id: { in: visible } }),
      ...(exclude && { NOT: { id: exclude } }),
      ...(q && {
        OR: [
          { referralCode: { contains: q, mode: 'insensitive' } },
          { companyName: { contains: q, mode: 'insensitive' } },
          { user: { name: { contains: q, mode: 'insensitive' } } },
          { user: { email: { contains: q, mode: 'insensitive' } } },
        ],
      }),
    },
    select: {
      id: true,
      referralCode: true,
      status: true,
      user: { select: { name: true, email: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  return NextResponse.json({
    partners: rows.map((r) => ({
      id: r.id,
      name: r.user.name,
      email: r.user.email,
      referralCode: r.referralCode,
      status: r.status,
    })),
  });
}
