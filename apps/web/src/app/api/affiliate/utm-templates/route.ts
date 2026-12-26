/** The partner saves their own UTM template for the link builder (BEY-8). */
import { type NextRequest, NextResponse } from 'next/server';
import { utmTemplateInput } from '@/lib/marketing-input';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const parsed = utmTemplateInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  if ((await prisma.utmTemplate.count({ where: { affiliateId: me.affiliate.id } })) >= 30)
    return NextResponse.json({ error: 'At most 30 templates; remove one first' }, { status: 400 });
  const t = await prisma.utmTemplate.create({
    data: { brandId: me.affiliate.brandId, affiliateId: me.affiliate.id, ...parsed.data },
    select: { id: true },
  });
  return NextResponse.json(t, { status: 201 });
}
