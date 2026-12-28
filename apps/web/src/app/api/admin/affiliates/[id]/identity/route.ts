/** Staff ask the provider again about a partner's newest identity check (ONB-5). */
import { refreshIdentityCheck } from '@fb/engine';
import { IdentityError } from '@fb/identity';
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { identitySummary } from '@/lib/compliance';
import { notifyIdentity } from '@/lib/notify';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const { partnerType } = await prisma.affiliate.findUniqueOrThrow({
    where: { id },
    select: { partnerType: true },
  });
  const check = await prisma.identityCheck.findFirst({
    where: { affiliateId: id, partnerType, levelName: { not: 'placeholder' } },
    orderBy: { updatedAt: 'desc' },
    select: { id: true },
  });
  if (!check)
    return NextResponse.json({ error: 'This partner has not started an identity check' }, { status: 404 });
  try {
    const r = await refreshIdentityCheck(prisma, check.id);
    await notifyIdentity(r);
    await logAuditAction({
      request,
      actorId: staffContext(request)?.userId,
      action: 'identity.check_refreshed',
      objectType: 'AFFILIATE',
      objectId: id,
      payload: { before: r.before, status: r.status },
    });
    return NextResponse.json({
      status: r.status,
      changed: r.changed,
      identity: await identitySummary(id, true),
    });
  } catch (e) {
    if (e instanceof IdentityError)
      return NextResponse.json({ error: `The provider did not answer: ${e.message}` }, { status: 424 });
    throw e;
  }
}
