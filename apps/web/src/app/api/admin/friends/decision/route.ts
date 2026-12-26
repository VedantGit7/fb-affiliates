/** A second person approves or rejects new refer-a-friend rules (COM-13, RAF-2). */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { decideFriendRules, friendAdminView, friendErrorResponse, friendInputError } from '@/lib/friends';
import { requirePermission, staffContext } from '@/lib/permissions';

const schema = z
  .object({
    versionId: z.string().min(1).max(60),
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(500).nullish(),
  })
  .strict();

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.approve');
  if (denied) return denied;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return friendInputError(parsed.error);
  const brandId = currentBrandId(request);
  const d = parsed.data;
  try {
    const r = await decideFriendRules({
      brandId,
      versionId: d.versionId,
      action: d.decision,
      note: d.note,
      by: staffContext(request)?.userId ?? null,
    });
    await logAuditAction({
      request,
      action: `friends.rules_${d.decision}`,
      objectType: 'friend_program',
      objectId: brandId,
      payload: { version: r.version, from: r.effectiveFrom, note: d.note ?? null },
    });
    return NextResponse.json({ program: await friendAdminView(brandId) });
  } catch (e) {
    return friendErrorResponse(e);
  }
}
