/** One of the partner's API keys (API-1): PATCH renames, pauses or resumes it; DELETE revokes it for good. */
import { type NextRequest, NextResponse } from 'next/server';
import { changeKey, keyChange, revokeKey } from '@/lib/api-keys';
import { logAuditAction } from '@/lib/audit';
import { requireAffiliate } from '@/lib/payments';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.api.manage' });
  if ('response' in me) return me.response;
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
  const me = await requireAffiliate(request, { permission: 'portal.api.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const revoked = await revokeKey(id, request.headers.get('x-user-id') as string);
  if (!revoked) return NextResponse.json({ error: 'Key not found' }, { status: 404 });
  await logAuditAction({
    request,
    action: 'api_key.revoke',
    objectType: 'api_key',
    objectId: id,
    payload: { name: revoked.name, prefix: revoked.prefix, affiliateId: me.affiliate.id },
  });
  return NextResponse.json({ ok: true });
}
