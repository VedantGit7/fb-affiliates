/**
 * A partner's own tracking domain (BEY-9), for staff: `check` looks up its DNS record now,
 * `activate` turns it on without the DNS check (e.g. the partner proved ownership another way),
 * `disable` turns it off (links on it then go to the brand's website), `enable` lets it be
 * checked again. DELETE removes it.
 */
import { checkPartnerDomain } from '@fb/ops';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const Action = z.object({ action: z.enum(['check', 'activate', 'disable', 'enable']) });

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const d = await prisma.partnerDomain.findFirst({ where: { id, brandId: brandNow() } });
  if (!d) return NextResponse.json({ error: 'Domain not found' }, { status: 404 });
  const parsed = Action.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose an action' }, { status: 400 });
  const { action } = parsed.data;
  let result: { status: string; error: string | null };
  if (action === 'check') {
    result = await checkPartnerDomain(prisma, id);
  } else {
    const status = action === 'activate' ? 'ACTIVE' : action === 'disable' ? 'DISABLED' : 'PENDING';
    await prisma.partnerDomain.update({
      where: { id },
      data: {
        status,
        changedById: me.userId,
        lastError: null,
        failingSince: null,
        failureNotifiedAt: null,
        ...(action === 'activate' && !d.verifiedAt && { verifiedAt: new Date() }),
      },
    });
    result = { status, error: null };
  }
  await logAuditAction({
    request,
    actorId: me.userId,
    action: `partner_domain.${action}`,
    objectType: 'AFFILIATE',
    objectId: d.affiliateId,
    payload: { domain: d.domain, from: d.status, to: result.status },
  });
  return NextResponse.json(result);
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const d = await prisma.partnerDomain.findFirst({ where: { id, brandId: brandNow() } });
  if (!d) return NextResponse.json({ error: 'Domain not found' }, { status: 404 });
  await prisma.partnerDomain.delete({ where: { id } });
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'partner_domain.delete',
    objectType: 'AFFILIATE',
    objectId: d.affiliateId,
    payload: { domain: d.domain },
  });
  return NextResponse.json({ deleted: true });
}
