/** Staff pause or resume a partner's postback, or turn its debug mode on or off (API-3). */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { debugUntil, postbackView } from '@/lib/postbacks';
import { prisma } from '@/lib/prisma';

const schema = z.object({ isActive: z.boolean().optional(), debug: z.boolean().optional() }).strict();

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Send isActive or debug' }, { status: 400 });
  const existing = await prisma.postback.findUnique({ where: { id } });
  if (!existing || !inScope(await visibleAffiliateIds(request), existing.affiliateId))
    return NextResponse.json({ error: 'Postback not found' }, { status: 404 });
  const updated = await prisma.postback.update({
    where: { id },
    data: { isActive: parsed.data.isActive, debugUntil: debugUntil(parsed.data.debug) },
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId as string,
    action: 'POSTBACK_UPDATED_BY_STAFF',
    objectType: 'POSTBACK',
    objectId: id,
    payload: { affiliateId: existing.affiliateId, ...parsed.data },
  });
  return NextResponse.json({ postback: postbackView(updated) });
}
