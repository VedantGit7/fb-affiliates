/**
 * Links & domains (MKT-4, TRK-10, BEY-8, BEY-9): the brand's tracking domain, website and the
 * hosts links may land on, the landing-page catalogue for partners' link builder, the brand's
 * UTM templates, and partners' own tracking domains.
 */
import { domainVerifyName, domainVerifyValue } from '@fb/shared/marketing';
import { type NextRequest, NextResponse } from 'next/server';
import { scopedTo, visibleAffiliateIds } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { linkSettings } from '@/lib/links';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.view');
  if (denied) return denied;
  const [brand, effective, landingPages, utmTemplates, domains, products] = await Promise.all([
    prisma.brand.findUniqueOrThrow({
      where: { id: brandNow() },
      select: {
        trackingDomain: true,
        landingUrl: true,
        allowedRedirectHosts: true,
        partnerDomainsEnabled: true,
      },
    }),
    linkSettings(prisma, brandNow()),
    prisma.landingPage.findMany({
      where: { brandId: brandNow() },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        product: { select: { id: true, name: true } },
        _count: { select: { creatives: true, smartTargets: true } },
      },
    }),
    prisma.utmTemplate.findMany({
      where: { brandId: brandNow(), affiliateId: null },
      orderBy: { name: 'asc' },
    }),
    prisma.partnerDomain.findMany({
      where: { brandId: brandNow(), ...scopedTo(await visibleAffiliateIds(request)) },
      orderBy: { createdAt: 'desc' },
      include: {
        affiliate: {
          select: { id: true, referralCode: true, user: { select: { name: true, email: true } } },
        },
      },
    }),
    prisma.product.findMany({
      where: { brandId: brandNow(), active: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
  ]);
  return NextResponse.json({
    settings: { ...brand, trackerUrl: effective.trackerUrl, effectiveLandingUrl: effective.landingUrl },
    allowedHosts: effective.allowedHosts,
    landingPages,
    utmTemplates,
    products,
    partnerDomains: domains.map(({ verifyToken, affiliate, ...d }) => ({
      ...d,
      partner: {
        id: affiliate.id,
        code: affiliate.referralCode,
        name: affiliate.user.name,
        email: affiliate.user.email,
      },
      record: { name: domainVerifyName(d.domain), value: domainVerifyValue(verifyToken) },
    })),
  });
}
