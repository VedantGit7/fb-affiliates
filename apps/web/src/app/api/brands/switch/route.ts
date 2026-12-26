/**
 * The brand switch in the portal (ROL-4): which brand to look at, kept in a cookie. A brand with
 * its own portal address is always that brand there; the cookie only matters elsewhere.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { BRAND_COOKIE, brandList } from '@/lib/brands';
import { USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  if (!request.headers.get(USER_ID_HEADER))
    return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const parsed = z.object({ brandId: z.string().min(1) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose a brand' }, { status: 400 });
  const brand = (await brandList(prisma)).find((b) => b.id === parsed.data.brandId && b.isActive);
  if (!brand) return NextResponse.json({ error: 'That brand is not open' }, { status: 404 });
  const res = NextResponse.json({ current: brand.id });
  res.cookies.set(BRAND_COOKIE, brand.id, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: request.nextUrl.protocol === 'https:',
    maxAge: 60 * 60 * 24 * 365,
  });
  return res;
}
