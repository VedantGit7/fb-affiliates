/**
 * The partner's loyalty level, the levels and what they give, and their progress (GAM-1, PRT-15).
 * `?brief=1` only says whether they are in a plan, for the menu.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { partnerLoyalty } from '@/lib/loyalty';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  if (request.nextUrl.searchParams.get('brief'))
    return NextResponse.json({
      inPlan:
        (await prisma.loyaltyStanding.count({
          where: { affiliateId: me.affiliate.id, toAt: null, plan: { status: 'ACTIVE' } },
        })) > 0,
    });
  return NextResponse.json({ loyalty: await partnerLoyalty(me.affiliate.id, me.affiliate.brandId) });
}
