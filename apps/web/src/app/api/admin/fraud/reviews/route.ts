/**
 * The review queue (SPEC FRD-3, DRM-1). GET lists held sales by status, oldest first, with why
 * they were held and what the partner would earn if approved:
 *   PENDING   waiting for a decision (the fraud rules held it, or it failed a customer quality rule)
 *   WAITING   held by a customer quality rule whose window is still running (the worker decides
 *             when it ends; staff may decide sooner)
 *   APPROVED, REJECTED
 * `held` keeps only fraud or only quality holds. POST approves or rejects one or more (a note is
 * needed to reject; `partnerNote` is what the partner is told, else a default); approving runs
 * the commission engine for the sale.
 */
import type { Prisma } from '@fb/db';
import {
  planEvent,
  previewOfferPayout,
  QUALITY_HELD_FOR,
  QUALITY_WINDOW,
  qualityRuleText,
  readQualitySnapshot,
} from '@fb/engine';
import { decideReview, ReviewError } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { affiliateFilter, inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const PAGE = 50;
const STATUSES = ['PENDING', 'WAITING', 'APPROVED', 'REJECTED'] as const;
type Tab = (typeof STATUSES)[number];
const query = z.object({
  status: z.enum(STATUSES).default('PENDING'),
  held: z.enum(['fraud', 'quality']).optional(),
  affiliateId: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.review');
  if (denied) return denied;
  const parsed = query.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid filter' }, { status: 400 });
  const { status, held, affiliateId, page } = parsed.data;
  const partners = affiliateFilter(await visibleAffiliateIds(request), affiliateId);
  const kind: Prisma.FraudReviewWhereInput =
    held === 'quality'
      ? { heldFor: { in: [...QUALITY_HELD_FOR] } }
      : held === 'fraud'
        ? { heldFor: { notIn: [...QUALITY_HELD_FOR] } }
        : {};
  const tab: Record<Tab, Prisma.FraudReviewWhereInput> = {
    PENDING: { status: 'PENDING', NOT: { heldFor: QUALITY_WINDOW } },
    WAITING: { status: 'PENDING', heldFor: QUALITY_WINDOW },
    APPROVED: { status: 'APPROVED' },
    REJECTED: { status: 'REJECTED' },
  };
  const where: Prisma.FraudReviewWhereInput = { AND: [tab[status], kind, partners] };
  const open = status === 'PENDING' || status === 'WAITING';
  const [rows, total, grouped, brand] = await Promise.all([
    prisma.fraudReview.findMany({
      where,
      orderBy:
        status === 'WAITING'
          ? [{ holdUntil: 'asc' }, { id: 'asc' }]
          : status === 'PENDING'
            ? [{ createdAt: 'asc' }, { id: 'asc' }]
            : [{ decidedAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * PAGE,
      take: PAGE,
      include: {
        event: {
          select: {
            id: true,
            type: true,
            source: true,
            externalId: true,
            orderId: true,
            occurredAt: true,
            amountCents: true,
            currency: true,
            netBaseCents: true,
            isFirstPurchase: true,
            learnedScore: true,
            learnedReasons: true,
            product: { select: { name: true } },
            trader: { select: { id: true, externalId: true, country: true } },
          },
        },
        affiliate: {
          select: {
            id: true,
            referralCode: true,
            riskLevel: true,
            riskScore: true,
            trustLevel: true,
            user: { select: { name: true } },
          },
        },
        decidedBy: { select: { name: true } },
      },
    }),
    prisma.fraudReview.count({ where }),
    prisma.fraudReview.groupBy({
      by: ['status', 'heldFor'],
      where: { AND: [kind, partners] },
      _count: { _all: true },
    }),
    // The brand being worked in (any brand's currency would do only with one brand)
    prisma.brand.findUnique({ where: { id: brandNow() }, select: { baseCurrency: true } }),
  ]);

  // What each waiting sale would earn the partner if approved (their own commission, no overrides)
  const earns = new Map<string, number>();
  if (open && rows.length) {
    const events = await prisma.platformEvent.findMany({ where: { id: { in: rows.map((r) => r.eventId) } } });
    for (const ev of events) {
      // A result of an offer pays its goal, not the plan (NET-2)
      if (ev.offerId) {
        const goal = await previewOfferPayout(prisma, ev).catch(() => null);
        if (goal != null) earns.set(ev.id, goal);
        continue;
      }
      const planned = await planEvent(prisma, ev).catch(() => null);
      if (planned)
        earns.set(
          ev.id,
          planned.lines.reduce((s, l) => s + l.amountCents, 0),
        );
    }
  }

  // Refunds and chargebacks on each open sale's order since: approving applies them too
  const refunded = new Map<string, number>();
  if (open && rows.length) {
    for (const r of rows) {
      const ev = r.event;
      if (!ev.trader) continue;
      const sum = await prisma.platformEvent.aggregate({
        where: {
          traderId: ev.trader.id,
          type: { in: ['REFUND', 'CHARGEBACK'] },
          status: 'PROCESSED',
          orderId: { in: [ev.externalId, ...(ev.orderId ? [ev.orderId] : [])] },
        },
        _sum: { amountCents: true },
      });
      if (sum._sum.amountCents) refunded.set(ev.id, Math.abs(sum._sum.amountCents));
    }
  }

  const counts: Record<Tab, number> = { PENDING: 0, WAITING: 0, APPROVED: 0, REJECTED: 0 };
  for (const g of grouped)
    counts[g.status === 'PENDING' && g.heldFor === QUALITY_WINDOW ? 'WAITING' : g.status] += g._count._all;
  return NextResponse.json({
    currency: brand?.baseCurrency ?? 'USD',
    total,
    pageSize: PAGE,
    counts,
    reviews: rows.map((r) => ({
      id: r.id,
      status: r.status,
      score: r.score,
      threshold: r.threshold,
      heldFor: r.heldFor,
      kind: (QUALITY_HELD_FOR as readonly string[]).includes(r.heldFor) ? 'quality' : 'fraud',
      holdUntil: r.holdUntil,
      rules: readQualitySnapshot(r.rules).map((q) => ({ id: q.id, name: q.name, text: qualityRuleText(q) })),
      reasons: r.reasons,
      note: r.note,
      partnerNote: r.partnerNote,
      createdAt: r.createdAt,
      decidedAt: r.decidedAt,
      decidedBy: r.decidedBy?.name ?? null,
      earnsCents: earns.get(r.eventId) ?? null,
      // The learned fraud score (BEY-11) next to the rules: watching, or on when it added points
      learned:
        r.event.learnedScore == null
          ? null
          : {
              score: r.event.learnedScore,
              reasons: Array.isArray(r.event.learnedReasons) ? r.event.learnedReasons : [],
              added:
                (Array.isArray(r.reasons) ? (r.reasons as { key?: string; points?: number }[]) : []).find(
                  (x) => x?.key === 'learned',
                )?.points ?? null,
            },
      event: {
        id: r.event.id,
        type: r.event.type,
        source: r.event.source,
        externalId: r.event.externalId,
        occurredAt: r.event.occurredAt,
        amountCents: r.event.amountCents,
        currency: r.event.currency,
        netBaseCents: r.event.netBaseCents,
        firstPurchase: r.event.isFirstPurchase === true,
        refundedCents: refunded.get(r.event.id) ?? 0,
        product: r.event.product?.name ?? null,
        trader: r.event.trader,
      },
      partner: {
        id: r.affiliate.id,
        name: r.affiliate.user.name,
        referralCode: r.affiliate.referralCode,
        riskLevel: r.affiliate.riskLevel,
        riskScore: r.affiliate.riskScore,
        trustLevel: r.affiliate.trustLevel,
      },
    })),
  });
}

const decide = z
  .object({
    ids: z.array(z.string().min(1).max(40)).min(1).max(100),
    decision: z.enum(['APPROVED', 'REJECTED']),
    note: z.string().trim().max(1000).optional(),
    partnerNote: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((b) => b.decision === 'APPROVED' || (b.note?.length ?? 0) >= 3, {
    message: 'Say why the sale is rejected',
    path: ['note'],
  });

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.review');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = decide.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { ids, decision, note, partnerNote } = parsed.data;
  const visible = await visibleAffiliateIds(request);
  if (visible) {
    const owners = await prisma.fraudReview.findMany({
      where: { id: { in: ids } },
      select: { affiliateId: true },
    });
    if (owners.some((r) => !inScope(visible, r.affiliateId)))
      return NextResponse.json({ error: 'One of the reviews is not in your data scope' }, { status: 404 });
  }
  const done: { id: string; commissions: number }[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of [...new Set(ids)]) {
    try {
      const r = await decideReview(prisma, id, decision, {
        by: staff?.userId ?? null,
        note: note ?? null,
        partnerNote: partnerNote ?? null,
      });
      done.push({ id, commissions: r.commissions });
      await logAuditAction({
        request,
        action: decision === 'APPROVED' ? 'fraud_review.approved' : 'fraud_review.rejected',
        objectType: 'EVENT',
        objectId: r.eventId,
        payload: {
          reviewId: id,
          affiliateId: r.affiliateId,
          note: note ?? null,
          partnerNote: partnerNote ?? null,
          commissions: r.commissions,
        },
      });
    } catch (e) {
      if (!(e instanceof ReviewError)) throw e;
      failed.push({ id, error: e.message });
    }
  }
  if (!done.length && failed.length === 1) {
    const only = failed[0] as { error: string };
    return NextResponse.json(
      { error: only.error },
      { status: only.error.startsWith('review not') ? 404 : 409 },
    );
  }
  return NextResponse.json({ done, failed });
}
