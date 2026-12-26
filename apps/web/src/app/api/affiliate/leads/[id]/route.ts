/** One of the partner's own leads, its email and phone masked */
import { type NextRequest, NextResponse } from 'next/server';
import { leadSettings, partnerLeadView } from '@/lib/leads';
import { partnerLanguage } from '@/lib/partner-leads';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.leads.send' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const lead = await prisma.lead.findFirst({
    where: { id, affiliateId: me.affiliate.id },
    include: { offer: { select: { name: true, portalTexts: true } } },
  });
  if (!lead) return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
  const [lang, settings] = await Promise.all([
    partnerLanguage(me.affiliate),
    leadSettings(prisma, me.affiliate.brandId),
  ]);
  return NextResponse.json(partnerLeadView(lead, settings.statuses, lang));
}
