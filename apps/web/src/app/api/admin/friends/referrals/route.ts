/** The friends who joined through a trader's link or code, and those who do not count, with why. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { currentBrandId } from '@/lib/current-brand';
import { listFriends, referralsQuery } from '@/lib/friend-lists';
import { friendInputError } from '@/lib/friends';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'friends.view');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = referralsQuery.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return friendInputError(parsed.error);
  return NextResponse.json(await listFriends(currentBrandId(request), parsed.data));
}
