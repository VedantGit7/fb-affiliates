/** Rename, pause or resume one of the partner's short links. Short links are not deleted: they may be printed or posted somewhere. */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const input = z
  .object({ name: z.string().trim().max(80).optional(), isActive: z.boolean().optional() })
  .strict();

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const { id } = await context.params;
  const parsed = input.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Send { name } or { isActive }' }, { status: 400 });
  const { count } = await prisma.shortLink.updateMany({
    where: {
      id,
      affiliateId: me.affiliate.id,
      ...(me.campaignIds && { campaignId: { in: me.campaignIds } }),
    },
    data: {
      ...(parsed.data.name !== undefined && { name: parsed.data.name || null }),
      ...(parsed.data.isActive !== undefined && { isActive: parsed.data.isActive }),
    },
  });
  if (!count) return NextResponse.json({ error: 'Short link not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
