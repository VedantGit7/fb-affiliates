/** Puts the brand's email services in a new order: the first is tried first. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { serviceOrder } from '@/lib/email-services';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = serviceOrder.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Give every service, in order' }, { status: 400 });
  const brandId = brandNow();
  const ids = parsed.data.ids;
  const all = await prisma.mailProvider.findMany({ where: { brandId }, select: { id: true } });
  if (all.length !== ids.length || new Set(ids).size !== ids.length || all.some((p) => !ids.includes(p.id)))
    return NextResponse.json({ error: 'Give every service once, in order' }, { status: 400 });
  await prisma.$transaction(
    ids.map((id, position) => prisma.mailProvider.update({ where: { id }, data: { position } })),
  );
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'email_service.reordered',
    objectType: 'email_service',
    objectId: ids[0] as string,
    payload: { ids },
  });
  return NextResponse.json({ ok: true });
}
