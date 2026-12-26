/** Removes a brand UTM template. Links already made keep their UTM values. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const t = await prisma.utmTemplate.findFirst({
    where: { id, brandId: brandNow(), affiliateId: null },
    select: { name: true },
  });
  if (!t) return NextResponse.json({ error: 'Template not found' }, { status: 404 });
  await prisma.utmTemplate.delete({ where: { id } });
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'utm_template.delete',
    objectType: 'UTM_TEMPLATE',
    objectId: id,
    payload: { name: t.name },
  });
  return NextResponse.json({ deleted: true });
}
