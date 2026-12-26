/**
 * Leads (LEAD-1, LEAD-2) for staff: every lead of the brand with its state, tries and status,
 * without the visitors' details. Filters by offer, partner, state, status, country and day.
 */
import type { Prisma } from '@fb/db';
import { LEAD_STATES } from '@fb/shared/leads';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { leadRowView, leadSettings } from '@/lib/leads';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const PAGE = 100;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const q = request.nextUrl.searchParams;
  const state = q.get('state');
  const day = (k: string) => {
    const v = q.get(k);
    return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null;
  };
  const from = day('from');
  const to = day('to');
  const find = q.get('q')?.trim();
  const where: Prisma.LeadWhereInput = {
    ...(q.get('offer') && { offerId: q.get('offer') as string }),
    ...(q.get('partner') && {
      affiliate: { referralCode: { equals: q.get('partner') as string, mode: 'insensitive' } },
    }),
    ...(state &&
      (LEAD_STATES as readonly string[]).includes(state) && { state: state as (typeof LEAD_STATES)[number] }),
    ...(q.get('status') && { status: q.get('status') as string }),
    ...(q.get('country') && { country: (q.get('country') as string).toUpperCase() }),
    ...((from || to) && {
      createdAt: { ...(from && { gte: from }), ...(to && { lt: new Date(to.getTime() + 86_400_000) }) },
    }),
    ...(find && { OR: [{ id: find }, { partnerRef: find }, { externalId: find }] }),
    // The advertiser's offer a distribution sent it with
    ...(q.get('target') && { targetOfferId: q.get('target') as string }),
  };
  const page = Math.max(0, Number(q.get('page')) || 0);
  const [rows, total, byState, offers, settings] = await Promise.all([
    prisma.lead.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: page * PAGE,
      take: PAGE,
      include: { offer: { select: { name: true } }, affiliate: { select: { referralCode: true } } },
    }),
    prisma.lead.count({ where }),
    prisma.lead.groupBy({ by: ['state'], where, _count: true }),
    prisma.offer.findMany({
      where: { leadProduct: { isNot: null } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    leadSettings(prisma, brandNow()),
  ]);
  const targetIds = [...new Set(rows.map((l) => l.targetOfferId).filter(Boolean) as string[])];
  const targets = targetIds.length
    ? await prisma.offer.findMany({ where: { id: { in: targetIds } }, select: { id: true, name: true } })
    : [];
  return NextResponse.json({
    leads: rows.map((l) =>
      leadRowView(
        { ...l, targetOffer: targets.find((t) => t.id === l.targetOfferId) ?? null },
        settings.statuses,
      ),
    ),
    total,
    page,
    pageSize: PAGE,
    byState: Object.fromEntries(byState.map((s) => [s.state, s._count])),
    offers,
    statuses: settings.statuses,
  });
}
