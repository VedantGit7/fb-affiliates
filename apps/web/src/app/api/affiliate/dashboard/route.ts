/**
 * The partner dashboard (SPEC PRT-1, PRT-3): KPIs for the chosen period against the period before
 * (clicks, sign-ups, first purchases, purchases, net revenue, commission, conversion rate, EPC),
 * a daily series, top campaigns and sub-IDs, the plan they earn under, their links, and their
 * affiliate manager's card. Measures hidden from partners (REP-5) are left out. The balance
 * widget reads /api/affiliate/balance.
 */

import { resolvePlan } from '@fb/engine';
import { zonedNow } from '@fb/shared/time-zone';
import { reportTimeZone, statsFreshness } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { planHeadline } from '@/lib/commission-rate';
import { partnerIbPlan } from '@/lib/ib-plans';
import { dailySeries, periodKpis, periodMoments, resolvePeriod } from '@/lib/kpis';
import { directLink, linkResults, linkSettings, trackingLink } from '@/lib/links';
import { hasNetwork } from '@/lib/network';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { hiddenFor, hideFields, PARTNER_AUDIENCE } from '@/lib/report-columns';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  const id = me.affiliate.id;
  const now = new Date();
  const zone = await reportTimeZone(prisma, me.affiliate.brandId);
  const { period, previous, label, key } = resolvePeriod(request.nextUrl.searchParams, zonedNow(now, zone));
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id },
    select: {
      referralCode: true,
      partnerGroupId: true,
      country: true,
      manager: {
        select: {
          name: true,
          email: true,
          telegram: true,
          whatsapp: true,
          profilePicture: true,
          status: true,
        },
      },
    },
  });
  const [kpis, before, series, links, settings, plan, freshness, hidden, ibPlan, network] = await Promise.all(
    [
      periodKpis(prisma, period, id),
      periodKpis(prisma, previous, id),
      dailySeries(prisma, period, id),
      linkResults(prisma, id, periodMoments(period, zone)),
      linkSettings(prisma, me.affiliate.brandId),
      resolvePlan(prisma, me.affiliate.brandId, {
        campaignId: null,
        affiliateId: id,
        partnerGroupId: a.partnerGroupId,
        country: a.country,
        at: now,
        acquiredAt: now,
      }),
      statsFreshness(prisma),
      hiddenFor(prisma, PARTNER_AUDIENCE, me.affiliate.brandId),
      // What they earn on their traders' trading (IB-1), when an IB plan covers them
      partnerIbPlan({ id, brandId: me.affiliate.brandId, partnerGroupId: a.partnerGroupId }, now),
      hasNetwork(id),
    ],
  );
  const hide = <T extends object>(v: T) => hideFields(v, hidden);
  const manager = a.manager && a.manager.status === 'ACTIVE' ? a.manager : null;
  return NextResponse.json({
    period: { key, label, from: period.from, to: period.to, timeZone: zone },
    kpis: hide(kpis),
    previous: hide(before),
    freshness: { asOf: freshness.asOf },
    series: series.map(hide),
    topCampaigns: links.campaigns
      .filter((c) => c.clicks || c.signups)
      .sort((x, y) => y.commissionCents - x.commissionCents || y.signups - x.signups || y.clicks - x.clicks)
      .slice(0, 5)
      .map(hide),
    topSubIds: links.subIds.rows.slice(0, 5).map(hide),
    plan: plan ? { name: plan.plan.name, headline: planHeadline(plan.plan) } : null,
    ibPlan,
    // The switch to the IB dashboard (IB-6): for partners with an IB plan, trading clients or subs,
    // who see every campaign
    ibDashboard: me.campaignIds === null && (ibPlan != null || network),
    referralCode: a.referralCode,
    defaultLink: trackingLink(settings.trackerUrl, a.referralCode),
    directLink: directLink(settings, a.referralCode),
    manager: manager
      ? {
          name: manager.name,
          email: manager.email,
          telegram: manager.telegram,
          whatsapp: manager.whatsapp,
          photo: manager.profilePicture,
        }
      : null,
  });
}
