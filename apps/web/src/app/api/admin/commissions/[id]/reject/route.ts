/** Reject a commission before it is approved (SPEC COM-7), with a reason. */
import { rejectCommission } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'commissions.adjust');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const owner = await prisma.commission.findUnique({ where: { id }, select: { affiliateId: true } });
  if (owner && !inScope(await visibleAffiliateIds(request), owner.affiliateId))
    return NextResponse.json({ error: 'Commission not found' }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Give a reason (3–500 characters)' }, { status: 400 });
  const ok = await rejectCommission(prisma, id, parsed.data.reason, staff?.userId ?? null);
  if (!ok) {
    const exists = await prisma.commission.findUnique({
      where: { id },
      select: { status: true, kind: true },
    });
    if (exists?.kind === 'SPLIT')
      return NextResponse.json(
        { error: 'A split follows the commission it comes from: reject that one instead' },
        { status: 409 },
      );
    return exists
      ? NextResponse.json(
          { error: `A ${exists.status.toLowerCase()} commission cannot be rejected` },
          { status: 409 },
        )
      : NextResponse.json({ error: 'Commission not found' }, { status: 404 });
  }
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'commission.reject',
    objectType: 'commission',
    objectId: id,
    payload: { reason: parsed.data.reason },
  });
  return NextResponse.json({ ok: true });
}
