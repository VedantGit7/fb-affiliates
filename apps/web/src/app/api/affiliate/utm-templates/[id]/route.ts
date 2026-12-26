/** Removes one of the partner's own UTM templates (the brand's cannot be removed here). */
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const { id } = await context.params;
  const r = await prisma.utmTemplate.deleteMany({ where: { id, affiliateId: me.affiliate.id } });
  if (!r.count) return NextResponse.json({ error: 'Template not found' }, { status: 404 });
  return NextResponse.json({ deleted: true });
}
