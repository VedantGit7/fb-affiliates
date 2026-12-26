/** What refer-a-friend rules would cost, before they are saved (RAF-2). */
import { friendRulesSchema } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { currentBrandId } from '@/lib/current-brand';
import { friendErrorResponse, friendInputError, previewFriendRules } from '@/lib/friends';
import { requirePermission } from '@/lib/permissions';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'friends.view');
  if (denied) return denied;
  const parsed = friendRulesSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return friendInputError(parsed.error);
  try {
    return NextResponse.json(await previewFriendRules(currentBrandId(request), parsed.data));
  } catch (e) {
    return friendErrorResponse(e);
  }
}
