/**
 * A partner's own lead report (LEAD-5): their leads per offer in a period: sent to us, taken,
 * refused, duplicates, sent to the advertiser, turned down, not taken by any advertiser, and sales.
 */
import { leadReport } from '@fb/ingest';
import { conversion } from '@fb/shared/lead-distribution';
import { textIn } from '@fb/shared/offers';
import { dayStart } from '@fb/shared/time-zone';
import { type NextRequest, NextResponse } from 'next/server';
import { reportPeriod } from '@/lib/lead-report';
import { partnerLanguage } from '@/lib/partner-leads';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.leads.send' });
  if ('response' in me) return me.response;
  const affiliate = me.affiliate;
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: affiliate.brandId },
    select: { id: true, timeZone: true },
  });
  const q = request.nextUrl.searchParams;
  const period = reportPeriod(q.get('from'), q.get('to'), brand.timeZone);
  if ('error' in period) return NextResponse.json({ error: period.error }, { status: 400 });
  const rows = await leadReport(prisma, {
    brandId: brand.id,
    from: dayStart(period.from, brand.timeZone),
    to: dayStart(period.toExclusive, brand.timeZone),
    by: 'offer',
    affiliateId: affiliate.id,
  });
  const language = await partnerLanguage(affiliate);
  const offers = await prisma.offer.findMany({
    where: { id: { in: rows.map((r) => r.key) } },
    select: { id: true, name: true, portalTexts: true },
  });
  return NextResponse.json({
    from: period.from,
    to: period.to,
    rows: rows.map((r) => {
      const o = offers.find((x) => x.id === r.key);
      const title = o
        ? textIn((o.portalTexts as { title?: unknown } | null)?.title, language) || o.name
        : r.name;
      // What happened at which advertiser is not the partner's to see
      return {
        offer_id: r.key,
        offer: title,
        received: r.received,
        accepted: r.accepted,
        refused: r.refused,
        duplicates: r.duplicates,
        sent: r.sent,
        turned_down: r.turnedDown,
        unplaced: r.unplaced,
        sales: r.sales,
        conversion: conversion(r),
      };
    }),
  });
}
