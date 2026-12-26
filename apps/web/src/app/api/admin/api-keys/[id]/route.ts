/**
 * One API key (API-1). PATCH renames, pauses or resumes the caller's own key. DELETE revokes it for
 * good: one's own, or anyone's for staff who see every partner. The row stays, with its usage log.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { changeKey, keyChange, revokeKey } from '@/lib/api-keys';
import { logAuditAction } from '@/lib/audit';
import { requirePermission } from '@/lib/permissions';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const { id } = await params;
  const parsed = keyChange.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  if (!(await changeKey(id, request.headers.get('x-user-id') as string, parsed.data)))
    return NextResponse.json({ error: 'Key not found' }, { status: 404 });
  await logAuditAction({
    request,
    action: 'api_key.update',
    objectType: 'api_key',
    objectId: id,
    payload: parsed.data,
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const { id } = await params;
  const userId = request.headers.get('x-user-id') as string;
  const everyone = (await visibleAffiliateIds(request)) === null;
  const revoked = await revokeKey(id, everyone ? null : userId);
  if (!revoked) return NextResponse.json({ error: 'Key not found' }, { status: 404 });
  await logAuditAction({
    request,
    action: 'api_key.revoke',
    objectType: 'api_key',
    objectId: id,
    payload: { name: revoked.name, prefix: revoked.prefix, owner: revoked.userId },
  });
  return NextResponse.json({ ok: true });
}
