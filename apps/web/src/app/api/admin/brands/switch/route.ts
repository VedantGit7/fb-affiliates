/**
 * The brand switch in the back office (ROL-4): the brands this staff member may work in, the one
 * they are in, and choosing another. The choice is kept in a cookie; the server checks it against
 * the staff member's brands on every request.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { BRAND_COOKIE, brandList, staffBrands } from '@/lib/brands';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

async function mine(request: NextRequest) {
  const me = await prisma.user.findUnique({
    where: { id: request.headers.get(USER_ID_HEADER) ?? '' },
    select: { staffBrandIds: true },
  });
  return staffBrands(await brandList(prisma), me?.staffBrandIds ?? []).map((b) => ({
    id: b.id,
    name: b.name,
    isActive: b.isActive,
  }));
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  return NextResponse.json({ current: currentBrandId(request), brands: await mine(request) });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const parsed = z.object({ brandId: z.string().min(1) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose a brand' }, { status: 400 });
  const brands = await mine(request);
  if (!brands.some((b) => b.id === parsed.data.brandId))
    return NextResponse.json({ error: 'You do not work in that brand' }, { status: 403 });
  const res = NextResponse.json({ current: parsed.data.brandId, brands });
  res.cookies.set(BRAND_COOKIE, parsed.data.brandId, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: request.nextUrl.protocol === 'https:',
    maxAge: 60 * 60 * 24 * 365,
  });
  return res;
}
