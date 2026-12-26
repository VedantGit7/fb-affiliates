/**
 * A signed-in person's brands (ROL-4): the brand being looked at, their partner account in each
 * brand they joined, and whether they may join this one from the portal.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { workInBrand } from '@/lib/current-brand';
import { partnerBrands } from '@/lib/partner-brands';
import { USER_ID_HEADER } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const brandId = workInBrand(request);
  const userId = request.headers.get(USER_ID_HEADER);
  if (!userId) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  return NextResponse.json(await partnerBrands(userId, brandId));
}
