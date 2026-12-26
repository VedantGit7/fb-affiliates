/**
 * Refer a friend: switch it on or off, a new key for the website's signature (shown once), and
 * withdrawing a change of the rules that does not count yet.
 */
import { newWidgetKey } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import {
  decideFriendRules,
  friendAdminView,
  friendErrorResponse,
  friendInputError,
  switchFriends,
} from '@/lib/friends';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('on') }).strict(),
  z.object({ action: z.literal('off') }).strict(),
  z.object({ action: z.literal('widget_key') }).strict(),
  z.object({ action: z.literal('withdraw'), versionId: z.string().min(1).max(60) }).strict(),
]);

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'friends.manage');
  if (denied) return denied;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return friendInputError(parsed.error);
  const brandId = currentBrandId(request);
  const by = staffContext(request)?.userId ?? null;
  const d = parsed.data;
  try {
    let key: string | undefined;
    let payload: Record<string, unknown> = {};
    if (d.action === 'on' || d.action === 'off') await switchFriends(brandId, d.action === 'on');
    else if (d.action === 'widget_key') key = await newWidgetKey(prisma, brandId);
    else payload = await decideFriendRules({ brandId, versionId: d.versionId, action: 'withdraw', by });
    await logAuditAction({
      request,
      action: `friends.${d.action}`,
      objectType: 'friend_program',
      objectId: brandId,
      payload,
    });
    return NextResponse.json(
      { ...(key && { key }), program: await friendAdminView(brandId) },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (e) {
    return friendErrorResponse(e);
  }
}
