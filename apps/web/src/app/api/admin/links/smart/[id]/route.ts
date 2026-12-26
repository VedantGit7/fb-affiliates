/** One of the programme's smart links (TRK-11): change it, turn it on or off, or remove it. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { removeSmartLink, SmartLinkError, smartLinkInput, updateSmartLink } from '@/lib/smart-links';

// Smart links of the programme (no partner), in the brand being worked in
const programme = () => ({ brandId: brandNow(), affiliateId: null });
type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const parsed = smartLinkInput.partial().safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  try {
    await updateSmartLink(prisma, programme(), id, parsed.data);
  } catch (e) {
    if (e instanceof SmartLinkError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'smart_link.update',
    objectType: 'SMART_LINK',
    objectId: id,
    payload: { ...parsed.data },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  try {
    const r = await removeSmartLink(prisma, programme(), id);
    await logAuditAction({
      request,
      actorId: me.userId,
      action: r.removed ? 'smart_link.delete' : 'smart_link.turn_off',
      objectType: 'SMART_LINK',
      objectId: id,
      payload: { name: r.name },
    });
    return NextResponse.json({ removed: r.removed });
  } catch (e) {
    if (e instanceof SmartLinkError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
