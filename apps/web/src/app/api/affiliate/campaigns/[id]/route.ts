/**
 * Renames a campaign or changes its status. A paused or archived campaign is hidden from the
 * pickers; its links keep working and keep counting (the key is what the links carry).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const Update = z
  .object({
    name: z.string().trim().min(1, 'Enter a name').max(120),
    status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']),
  })
  .partial();

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const { id } = await context.params;
  const parsed = Update.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  if (me.campaignIds && !me.campaignIds.includes(id))
    return NextResponse.json({ error: 'Campaign not found' }, { status: 404 });
  const r = await prisma.campaign.updateMany({
    where: { id, affiliateId: me.affiliate.id },
    data: parsed.data,
  });
  if (!r.count) return NextResponse.json({ error: 'Campaign not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
