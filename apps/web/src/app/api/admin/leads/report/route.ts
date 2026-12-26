/**
 * Lead reports (LEAD-5): leads received in a period per partner, offer or advertiser: accepted,
 * refused, duplicates, sent, turned down, moved on to another advertiser, kept for staff, sales and
 * the share of sent leads that became sales. The period is in the brand's days.
 */
import { leadReport } from '@fb/ingest';
import { conversion, LEAD_REPORT_GROUPS, type LeadReportGroup } from '@fb/shared/lead-distribution';
import { dayStart } from '@fb/shared/time-zone';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { reportPeriod } from '@/lib/lead-report';
import { bad } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const q = request.nextUrl.searchParams;
  const by = (q.get('by') ?? 'partner') as LeadReportGroup;
  if (!LEAD_REPORT_GROUPS.includes(by)) return bad('Group by partner, offer or advertiser');
  const brandId = brandNow();
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { timeZone: true } });
  const period = reportPeriod(q.get('from'), q.get('to'), brand.timeZone);
  if ('error' in period) return bad(period.error);
  const rows = await leadReport(prisma, {
    brandId,
    from: dayStart(period.from, brand.timeZone),
    to: dayStart(period.toExclusive, brand.timeZone),
    by,
    offerIds: q.get('offer') ? [q.get('offer') as string] : null,
  });
  return NextResponse.json({
    by,
    from: period.from,
    to: period.to,
    rows: rows.map((r) => ({ ...r, conversion: conversion(r) })),
  });
}
