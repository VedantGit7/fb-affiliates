/** The offers marketplace (NET-3): the offers a partner may promote or ask for, in their language. */
import { offeredLanguage } from '@fb/mail';
import { type NextRequest, NextResponse } from 'next/server';
import { partnerOffers } from '@/lib/offer-marketplace';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  // For the menu: whether there is any offer to show
  if (request.nextUrl.searchParams.get('brief') === '1') {
    const any = await prisma.offer.count({
      where: {
        status: 'ACTIVE',
        OR: [
          { visibility: 'PUBLIC' },
          { visibility: 'PRIVATE', access: { some: { affiliateId: me.affiliate.id } } },
        ],
      },
    });
    return NextResponse.json({ any: any > 0 });
  }
  const [affiliate, user, brand] = await Promise.all([
    prisma.affiliate.findUniqueOrThrow({ where: { id: me.affiliate.id }, select: { referralCode: true } }),
    prisma.user.findUnique({ where: { id: me.affiliate.userId }, select: { locale: true } }),
    prisma.brand.findUniqueOrThrow({ where: { id: me.affiliate.brandId }, select: { baseCurrency: true } }),
  ]);
  // The partner's language, if the brand offers it
  const lang = await offeredLanguage(prisma, user?.locale, me.affiliate.brandId);
  const offers = await partnerOffers({ ...me.affiliate, referralCode: affiliate.referralCode }, lang);
  return NextResponse.json({ currency: brand.baseCurrency, offers });
}
