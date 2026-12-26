import { resolvePlan } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { withAudit } from '@/lib/audit';
import { planHeadline } from '@/lib/commission-rate';
import { partnerStats } from '@/lib/partner-stats';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

/**
 * The signed-in partner: account, profile, lifetime totals from the platform data and the plan a
 * trader referred today would earn under. Rebuilt in step 2.1 without Refferq's old referral,
 * conversion and balance fields. The dashboard (/api/affiliate/dashboard) has the period figures.
 */
export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const affiliate = await prisma.affiliate.findUnique({
    where: { id: me.affiliate.id },
    select: {
      id: true,
      brandId: true,
      referralCode: true,
      country: true,
      companyName: true,
      website: true,
      partnerGroupId: true,
      createdAt: true,
      brand: { select: { baseCurrency: true } },
      user: { select: { id: true, name: true, email: true, role: true, status: true } },
    },
  });
  if (!affiliate) return NextResponse.json({ error: 'Affiliate profile not found' }, { status: 404 });
  const stats = (await partnerStats(prisma, [affiliate.id])).get(affiliate.id);
  const now = new Date();
  const resolved = await resolvePlan(prisma, affiliate.brandId, {
    campaignId: null,
    affiliateId: affiliate.id,
    partnerGroupId: affiliate.partnerGroupId,
    country: null,
    at: now,
    acquiredAt: now,
  });
  const currency = affiliate.brand.baseCurrency;
  const { user, brand: _brand, ...profile } = affiliate;
  return NextResponse.json({
    success: true,
    user,
    affiliate: profile,
    currency,
    stats: {
      clicks: stats?.clicks ?? 0,
      traders: stats?.leads ?? 0,
      buyers: stats?.customers ?? 0,
      netRevenueCents: stats?.revenueCents ?? 0,
      commissionCents: stats?.earningsCents ?? 0,
    },
    plan: resolved ? { headline: planHeadline(resolved.plan, currencySymbol(currency)) } : null,
  });
}

function currencySymbol(currency: string): string {
  const part = new Intl.NumberFormat('en', { style: 'currency', currency })
    .formatToParts(0)
    .find((p) => p.type === 'currency');
  return part?.value ?? currency;
}

/**
 * Retired: Refferq's profile update let a partner change their sign-in email without checking it
 * and overwrote payout details. The profile is edited through /api/affiliate/account.
 */
async function handlePUT() {
  return NextResponse.json(
    { error: 'This endpoint is retired. Use /api/affiliate/account.', code: 'GONE' },
    { status: 410 },
  );
}

export const PUT = withAudit('partner.profile_updated', 'affiliate', handlePUT);
