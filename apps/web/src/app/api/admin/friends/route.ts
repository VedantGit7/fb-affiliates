/** Refer a friend (SPEC RAF-1 to RAF-3): everything the settings screens show, and saving a part. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import {
  friendAdminView,
  friendErrorResponse,
  friendInputError,
  friendSaveSchema,
  saveFriendPart,
} from '@/lib/friends';
import { requirePermission, staffContext } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'friends.view');
  if (denied) return denied;
  return NextResponse.json(await friendAdminView(currentBrandId(request)));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'friends.manage');
  if (denied) return denied;
  const parsed = friendSaveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return friendInputError(parsed.error);
  const brandId = currentBrandId(request);
  const save = parsed.data;
  try {
    const r = await saveFriendPart({ brandId, by: staffContext(request)?.userId ?? null, save });
    if (r.outcome !== 'unchanged')
      await logAuditAction({
        request,
        action: `friends.${save.part}`,
        objectType: 'friend_program',
        objectId: brandId,
        payload: {
          outcome: r.outcome,
          ...(r.effectiveFrom && { from: r.effectiveFrom }),
          ...(save.part === 'rules' && save.note && { note: save.note }),
          changed: r.changed,
        },
      });
    return NextResponse.json({
      outcome: r.outcome,
      effectiveFrom: r.effectiveFrom,
      program: await friendAdminView(brandId),
    });
  } catch (e) {
    return friendErrorResponse(e);
  }
}
