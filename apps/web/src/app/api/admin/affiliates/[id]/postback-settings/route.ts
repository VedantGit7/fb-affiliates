/**
 * Whether a partner's postbacks may carry the sale amount ({amount}). Sale amounts are hidden
 * unless staff allow them (SPEC API-2).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z.object({ shareAmounts: z.boolean() }).strict();

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Send shareAmounts: true or false' }, { status: 400 });
  const affiliate = await prisma.affiliate.findUnique({ where: { id }, select: { postbackAmounts: true } });
  if (!affiliate) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  await prisma.affiliate.update({ where: { id }, data: { postbackAmounts: parsed.data.shareAmounts } });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId as string,
    action: 'POSTBACK_AMOUNTS_CHANGED',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: { from: affiliate.postbackAmounts, to: parsed.data.shareAmounts },
  });
  return NextResponse.json({ shareAmounts: parsed.data.shareAmounts });
}
