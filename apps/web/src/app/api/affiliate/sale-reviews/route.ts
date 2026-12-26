/**
 * The partner's sales that are held or were rejected, and why (SPEC FRD-3, DRM-1; OPEN-ITEMS
 * 4.2). Held sales earn nothing yet:
 *   checking   a customer quality rule's window is running; the rule's message and when it ends
 *   in_review  staff are checking it (fraud rules, or a failed quality check). Fraud scores and
 *              their reasons are not shown to partners
 * Rejected sales (the last 180 days) carry what staff chose to tell the partner. Newest first.
 */
import { QUALITY_FAILED, QUALITY_WINDOW, qualityPartnerText, readQualitySnapshot } from '@fb/engine';
import { DEFAULT_PARTNER_NOTE } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const PAGE = 50;
const REJECTED_DAYS = 180;
const IN_REVIEW = 'We are checking this sale before it counts. It earns once approved.';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.traders.view' });
  if ('response' in me) return me.response;
  const affiliateId = me.affiliate.id;
  const page = Math.max(1, Math.min(10_000, Number(request.nextUrl.searchParams.get('page')) || 1));
  const since = new Date(Date.now() - REJECTED_DAYS * 86_400_000);
  const where = {
    affiliateId,
    OR: [{ status: 'PENDING' as const }, { status: 'REJECTED' as const, decidedAt: { gte: since } }],
  };
  const [rows, total, grouped] = await Promise.all([
    prisma.fraudReview.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * PAGE,
      take: PAGE,
      select: {
        id: true,
        status: true,
        heldFor: true,
        holdUntil: true,
        rules: true,
        partnerNote: true,
        decidedAt: true,
        event: {
          select: {
            type: true,
            occurredAt: true,
            netBaseCents: true,
            isFirstPurchase: true,
            product: { select: { name: true } },
            trader: { select: { externalId: true } },
          },
        },
      },
    }),
    prisma.fraudReview.count({ where }),
    prisma.fraudReview.groupBy({ by: ['status', 'heldFor'], where, _count: { _all: true } }),
  ]);
  const counts = { checking: 0, in_review: 0, rejected: 0 };
  for (const g of grouped) {
    const n = g._count._all;
    if (g.status === 'REJECTED') counts.rejected += n;
    else if (g.heldFor === QUALITY_WINDOW) counts.checking += n;
    else counts.in_review += n;
  }
  return NextResponse.json({
    counts,
    total,
    page,
    pageSize: PAGE,
    sales: rows.map((r) => {
      const [rule] = readQualitySnapshot(r.rules);
      const state =
        r.status === 'REJECTED' ? 'rejected' : r.heldFor === QUALITY_WINDOW ? 'checking' : 'in_review';
      const message =
        state === 'rejected'
          ? (r.partnerNote ?? DEFAULT_PARTNER_NOTE)
          : rule && (state === 'checking' || r.heldFor === QUALITY_FAILED)
            ? qualityPartnerText(rule)
            : IN_REVIEW;
      return {
        id: r.id,
        state,
        message,
        until: state === 'checking' ? r.holdUntil : null,
        decidedAt: r.decidedAt,
        type: r.event.type,
        firstPurchase: r.event.isFirstPurchase === true,
        occurredAt: r.event.occurredAt,
        netCents: r.event.netBaseCents,
        product: r.event.product?.name ?? null,
        trader: r.event.trader?.externalId ?? null,
      };
    }),
  });
}
