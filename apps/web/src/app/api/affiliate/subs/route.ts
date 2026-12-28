/**
 * The partner's sub-affiliates (MT-1, MT-5, PRT-12): their sub link, their own master, the
 * overrides their plan pays, and everyone below them at any depth with each one's results and
 * what the partner earned on them over a date range.
 */
import { readOverrides, resolvePlan, splitAt } from '@fb/engine';
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { appUrl } from '@/lib/brand';
import { splitsFromSubs } from '@/lib/network';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { mastersApprove, pendingSubs } from '@/lib/sub-approval';
import { rangeFrom, subLinkUrl, subTree } from '@/lib/subs';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.subs.manage' });
  if ('response' in me) return me.response;
  const range = rangeFrom(request.nextUrl.searchParams, await reportTimeZone(prisma));
  const now = new Date();
  const [a, brand] = await Promise.all([
    prisma.affiliate.findUniqueOrThrow({
      where: { id: me.affiliate.id },
      select: {
        referralCode: true,
        partnerGroupId: true,
        country: true,
        master: { select: { referralCode: true, user: { select: { name: true } } } },
      },
    }),
    prisma.brand.findUniqueOrThrow({ where: { id: me.affiliate.brandId }, select: { inviteOnly: true } }),
  ]);
  const [plan, subs, split, fromSubs, canDecide, pending] = await Promise.all([
    resolvePlan(prisma, me.affiliate.brandId, {
      campaignId: null,
      affiliateId: me.affiliate.id,
      partnerGroupId: a.partnerGroupId,
      country: a.country,
      at: now,
      acquiredAt: now,
    }),
    subTree(me.affiliate.id, range),
    splitAt(prisma, me.affiliate.id, now),
    splitsFromSubs(me.affiliate.id, now),
    mastersApprove(me.affiliate.brandId),
    pendingSubs(me.affiliate.id),
  ]);
  const overrides = readOverrides(plan?.plan.overrides);
  return NextResponse.json({
    range: { from: range.from, to: new Date(range.to.getTime() - 86_400_000) },
    // In an invite-only programme the sub link does not let anyone in: invite links do
    link: brand.inviteOnly ? null : subLinkUrl(appUrl(), a.referralCode),
    inviteOnly: brand.inviteOnly,
    master: a.master ? { referralCode: a.master.referralCode, name: a.master.user.name } : null,
    overrides,
    // MT-4: the share of their commission they give their master, and the subs who split with them
    split: split ? { percent: split.percent } : null,
    splitsFromSubs: fromSubs.map((s) => ({ referralCode: s.referralCode, percent: s.percent })),
    // Applications under the partner; they may approve or decline them when canDecide
    canDecide,
    pending,
    subs,
    totals: {
      subs: subs.length,
      direct: subs.filter((s) => s.depth === 1).length,
      signups: subs.reduce((t, s) => t + s.signups, 0),
      firstPurchases: subs.reduce((t, s) => t + s.firstPurchases, 0),
      revenueCents: subs.reduce((t, s) => t + s.revenueCents, 0),
      overrideCents: subs.reduce((t, s) => t + s.overrideCents, 0),
    },
  });
}
