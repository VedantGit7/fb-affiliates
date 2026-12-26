/** Traders who invite (RAF-1): their codes and numbers; blocking one and giving another code. */
import { setMemberStatus } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { changeFriendCode, listFriendMembers, membersQuery } from '@/lib/friend-lists';
import { friendErrorResponse, friendInputError } from '@/lib/friends';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'friends.view');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = membersQuery.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return friendInputError(parsed.error);
  return NextResponse.json(await listFriendMembers(currentBrandId(request), parsed.data));
}

const memberId = z.string().min(1).max(60);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('block'), memberId, reason: z.string().trim().max(500) }).strict(),
  z.object({ action: z.literal('unblock'), memberId }).strict(),
  z.object({ action: z.literal('code'), memberId, code: z.string().max(60) }).strict(),
]);

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'friends.manage');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return friendInputError(parsed.error);
  const brandId = currentBrandId(request);
  const d = parsed.data;
  try {
    let payload: Record<string, unknown>;
    if (d.action === 'code') {
      const r = await changeFriendCode({ brandId, memberId: d.memberId, code: d.code });
      payload = { before: r.from, after: r.to };
    } else {
      const reason = d.action === 'block' ? d.reason : null;
      const r = await setMemberStatus(prisma, {
        brandId,
        memberId: d.memberId,
        block: d.action === 'block',
        reason,
      });
      payload = { friendCode: r.code, reason, rewardsRefused: r.refused };
    }
    await logAuditAction({
      request,
      action: `friend_member.${d.action}`,
      objectType: 'friend_member',
      objectId: d.memberId,
      payload,
    });
    return NextResponse.json({ ok: true, ...payload });
  } catch (e) {
    return friendErrorResponse(e);
  }
}
