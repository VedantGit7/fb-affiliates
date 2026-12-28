/**
 * A partner approves or declines a sub-affiliate who applied under them (`{ decision, reason }`),
 * when the program lets partners decide (see lib/sub-approval). A decline needs a reason.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { notifySubDecided } from '@/lib/notify';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { decideSub } from '@/lib/sub-approval';

const input = z
  .object({
    decision: z.enum(['APPROVE', 'DECLINE']),
    reason: z.string().trim().max(500).nullish(),
  })
  .strict();

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const me = await requireAffiliate(request, { permission: 'portal.subs.manage' });
  if ('response' in me) return me.response;
  const { id } = await context.params;
  const parsed = input.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Choose approve or decline' }, { status: 400 });
  const actorUserId = request.headers.get('x-user-id')!;
  const r = await decideSub({
    brandId: me.affiliate.brandId,
    masterId: me.affiliate.id,
    subId: id.slice(0, 64),
    decision: parsed.data.decision,
    reason: parsed.data.reason,
    actorUserId,
  });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  const master = await prisma.affiliate.findUniqueOrThrow({
    where: { id: me.affiliate.id },
    select: { referralCode: true },
  });
  await logAuditAction({
    request,
    actorId: actorUserId,
    action: 'PARTNER_STATUS_CHANGED',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: {
      from: 'PENDING',
      to: r.status,
      reason: parsed.data.reason ?? null,
      by: 'master',
      masterId: me.affiliate.id,
      ...(me.memberId && { teamMemberId: me.memberId }),
    },
  });
  await notifySubDecided({
    subId: id,
    subName: r.subName,
    masterCode: master.referralCode,
    status: r.status,
  });
  return NextResponse.json({ ok: true, status: r.status });
}
