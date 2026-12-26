/** Refer-a-friend rewards (RAF-2): the list, and approving, refusing or marking them as given. */
import { decideFriendRewards } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { listFriendRewards, rewardsQuery } from '@/lib/friend-lists';
import { friendErrorResponse, friendInputError } from '@/lib/friends';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'friends.view');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = rewardsQuery.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return friendInputError(parsed.error);
  return NextResponse.json(await listFriendRewards(currentBrandId(request), parsed.data));
}

const schema = z
  .object({
    ids: z.array(z.string().min(1).max(60)).min(1, 'Choose at least one reward').max(200),
    action: z.enum(['approve', 'refuse', 'given']),
    /** refuse: why */
    note: z.string().trim().max(500).nullish(),
    /** given: how, e.g. the payment reference */
    reference: z.string().trim().max(200).nullish(),
  })
  .strict();

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'friends.approve');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return friendInputError(parsed.error);
  const d = parsed.data;
  const ids = [...new Set(d.ids)];
  try {
    const done = await decideFriendRewards(prisma, {
      ...d,
      ids,
      brandId: currentBrandId(request),
      by: staffContext(request)?.userId ?? null,
    });
    for (const id of done)
      await logAuditAction({
        request,
        action: `friend_reward.${d.action}`,
        objectType: 'friend_reward',
        objectId: id,
        payload: { note: d.note ?? null, reference: d.reference ?? null },
      });
    return NextResponse.json({ done, skipped: ids.length - done.length });
  } catch (e) {
    return friendErrorResponse(e);
  }
}
