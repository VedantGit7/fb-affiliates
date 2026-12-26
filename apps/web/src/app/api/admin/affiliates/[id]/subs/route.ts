/**
 * A partner's place in the sub-affiliate tree (ADM-3 Sub-affiliates tab, MT-5): their masters up
 * to the top, everyone below them with each one's results and the overrides the partner earned
 * on them, the history of master changes and the partner's invite links.
 */
import { chainOf, readOverrides, resolvePlan } from '@fb/engine';
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { appUrl } from '@/lib/brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { presentInvite, rangeFrom, subLinkUrl, subTree } from '@/lib/subs';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: {
      id: true,
      brandId: true,
      referralCode: true,
      partnerGroupId: true,
      country: true,
      joinedVia: true,
    },
  });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const range = rangeFrom(request.nextUrl.searchParams, await reportTimeZone(prisma));
  const now = new Date();
  const [chain, subs, history, invites, plan] = await Promise.all([
    chainOf(prisma, id),
    subTree(id, range, { staff: true }),
    prisma.affiliateMasterChange.findMany({
      where: { affiliateId: id },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { changedBy: { select: { name: true } } },
    }),
    prisma.partnerInvite.findMany({
      where: { masterId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { partnerGroup: { select: { name: true } } },
    }),
    resolvePlan(prisma, a.brandId, {
      campaignId: null,
      affiliateId: id,
      partnerGroupId: a.partnerGroupId,
      country: a.country,
      at: now,
      acquiredAt: now,
    }),
  ]);
  const codes = new Map(
    (
      await prisma.affiliate.findMany({
        where: {
          id: { in: history.flatMap((h) => [h.fromMasterId, h.toMasterId]).filter((x): x is string => !!x) },
        },
        select: { id: true, referralCode: true },
      })
    ).map((x) => [x.id, x.referralCode]),
  );
  return NextResponse.json({
    range: { from: range.from, to: new Date(range.to.getTime() - 86_400_000) },
    link: subLinkUrl(appUrl(), a.referralCode),
    joinedVia: a.joinedVia,
    chain: chain.map((m) => ({
      id: m.id,
      depth: m.depth,
      referralCode: m.referralCode,
      name: m.name,
      active: m.active,
    })),
    plan: plan ? { id: plan.plan.id, name: plan.plan.name } : null,
    overrides: readOverrides(plan?.plan.overrides),
    subs,
    history: history.map((h) => ({
      at: h.createdAt,
      from: h.fromMasterId ? (codes.get(h.fromMasterId) ?? 'removed partner') : null,
      to: h.toMasterId ? (codes.get(h.toMasterId) ?? 'removed partner') : null,
      reason: h.reason,
      by: h.changedBy?.name ?? null,
    })),
    invites: invites.map((i) => presentInvite(i, appUrl())),
  });
}
