/**
 * One trader for staff (SPEC ADM-7): partner and how they were attributed (with the history),
 * the click, events, trading accounts and commissions. POST: reassign to another partner
 * (TRK-13, referrals.manage) or enter an event by hand (EVT-9, transactions.manage).
 */
import { randomUUID } from 'node:crypto';
import { ingestEvent, reassignTrader } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { manualEventInput, traderTotals } from '@/lib/traders';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'referrals.view');
  if (denied) return denied;
  const { id } = await context.params;
  const owner = await prisma.trader.findUnique({ where: { id }, select: { affiliateId: true } });
  const ids = await visibleAffiliateIds(request);
  if (owner && ids && !inScope(ids, owner.affiliateId))
    return NextResponse.json({ error: 'Trader not found' }, { status: 404 });
  const t = await prisma.trader.findUnique({
    where: { id },
    include: {
      affiliate: { select: { id: true, referralCode: true, user: { select: { name: true, email: true } } } },
      click: {
        select: {
          id: true,
          createdAt: true,
          country: true,
          device: true,
          landingUrl: true,
          referrer: true,
          s1: true,
          s2: true,
          s3: true,
          s4: true,
          s5: true,
          campaign: { select: { key: true } },
          affiliate: { select: { referralCode: true } },
        },
      },
      attributionLog: {
        orderBy: { effectiveAt: 'desc' },
        select: {
          id: true,
          method: true,
          reason: true,
          effectiveAt: true,
          fromAffiliate: { select: { referralCode: true, user: { select: { name: true } } } },
          toAffiliate: { select: { referralCode: true, user: { select: { name: true } } } },
          changedBy: { select: { name: true } },
        },
      },
      tradingAccounts: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          externalId: true,
          stage: true,
          status: true,
          openedAt: true,
          product: { select: { name: true } },
        },
      },
    },
  });
  if (!t) return NextResponse.json({ error: 'Trader not found' }, { status: 404 });
  const [events, commissions, totals] = await Promise.all([
    prisma.platformEvent.findMany({
      where: { traderId: id },
      orderBy: { occurredAt: 'desc' },
      take: 200,
      select: {
        id: true,
        type: true,
        source: true,
        status: true,
        externalId: true,
        orderId: true,
        amountCents: true,
        currency: true,
        netBaseCents: true,
        coupon: true,
        occurredAt: true,
        error: true,
        product: { select: { name: true } },
        affiliate: { select: { referralCode: true } },
      },
    }),
    prisma.commission.findMany({
      where: { traderId: id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        status: true,
        kind: true,
        amountCents: true,
        reversedCents: true,
        createdAt: true,
        eventId: true,
        affiliate: { select: { referralCode: true } },
      },
    }),
    traderTotals(prisma, [id]),
  ]);
  return NextResponse.json({
    trader: {
      id: t.id,
      platform: t.platform,
      externalId: t.externalId,
      country: t.country,
      method: t.attributionMethod,
      promoCode: t.promoCode,
      signedUpAt: t.signedUpAt,
      firstPurchaseAt: t.firstPurchaseAt,
      createdAt: t.createdAt,
      hasEmail: !!t.emailHash,
    },
    partner: t.affiliate
      ? { id: t.affiliate.id, name: t.affiliate.user.name, code: t.affiliate.referralCode }
      : null,
    click: t.click,
    history: t.attributionLog.map((h) => ({
      id: h.id,
      method: h.method,
      reason: h.reason,
      at: h.effectiveAt,
      from: h.fromAffiliate ? `${h.fromAffiliate.user.name} (${h.fromAffiliate.referralCode})` : null,
      to: h.toAffiliate ? `${h.toAffiliate.user.name} (${h.toAffiliate.referralCode})` : null,
      by: h.changedBy?.name ?? 'System',
    })),
    // Trading totals per account (MTR-4), base currency
    tradingAccounts: await Promise.all(
      t.tradingAccounts.map(async (a) => {
        const sum = await prisma.tradingDay.aggregate({
          where: { tradingAccountId: a.id },
          _sum: { trades: true, lotsHundredths: true, volumeCents: true, profitCents: true },
          _max: { day: true },
        });
        return {
          ...a,
          trades: sum._sum.trades ?? 0,
          lots: Number(sum._sum.lotsHundredths ?? 0) / 100,
          volumeCents: Number(sum._sum.volumeCents ?? 0),
          profitCents: Number(sum._sum.profitCents ?? 0),
          lastTradeDay: sum._max.day,
        };
      }),
    ),
    events,
    commissions,
    totals: totals.get(id),
  });
}

const reassign = z.object({
  action: z.literal('reassign'),
  affiliateId: z.string().min(1).max(40),
  reason: z.string().trim().min(3, 'Enter a reason').max(500),
});

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'referrals.view');
  if (denied) return denied;
  // Each action then needs its own permission as well
  const { id } = await context.params;
  const owner = await prisma.trader.findUnique({ where: { id }, select: { affiliateId: true } });
  const ids = await visibleAffiliateIds(request);
  if (owner && ids && !inScope(ids, owner.affiliateId))
    return NextResponse.json({ error: 'Trader not found' }, { status: 404 });
  const body = await request.json().catch(() => ({}));
  const actorId = request.headers.get('x-user-id') ?? '';

  if (body?.action === 'reassign') {
    const cannot = requirePermission(request, 'referrals.manage');
    if (cannot) return cannot;
    const parsed = reassign.safeParse(body);
    if (!parsed.success)
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid input' },
        { status: 400 },
      );
    if (!inScope(ids, parsed.data.affiliateId))
      return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
    const r = await reassignTrader(prisma, {
      traderId: id,
      toAffiliateId: parsed.data.affiliateId,
      reason: parsed.data.reason,
      staffId: actorId,
    });
    if (!r.ok)
      return NextResponse.json({ error: r.error }, { status: r.error === 'Trader not found' ? 404 : 409 });
    await logAuditAction({
      request,
      actorId,
      action: 'TRADER_REASSIGNED',
      objectType: 'TRADER',
      objectId: id,
      payload: { from: r.fromAffiliateId, to: parsed.data.affiliateId, reason: parsed.data.reason },
    });
    return NextResponse.json({ ok: true });
  }

  if (body?.action === 'event') {
    const cannot = requirePermission(request, 'transactions.manage');
    if (cannot) return cannot;
    const parsed = manualEventInput.safeParse(body);
    if (!parsed.success)
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid input' },
        { status: 400 },
      );
    const trader = await prisma.trader.findUnique({
      where: { id },
      select: { brandId: true, platform: true, externalId: true },
    });
    if (!trader) return NextResponse.json({ error: 'Trader not found' }, { status: 404 });
    const e = parsed.data;
    const isPurchase = e.type === 'PURCHASE' || e.type === 'RESET';
    const result = await ingestEvent(
      prisma,
      {
        type: e.type,
        // A hand-entered purchase is keyed by its order, so entering it twice is refused
        externalId: isPurchase ? `manual-${e.orderId}` : `manual-${randomUUID()}`,
        orderId: e.orderId,
        occurredAt: e.occurredAt,
        trader: { externalId: trader.externalId },
        ...(e.productExternalId && { product: { externalId: e.productExternalId } }),
        amountCents: Math.round(e.amount * 100),
        currency: e.currency,
        raw: { enteredBy: actorId, note: e.note },
      },
      { brandId: trader.brandId, source: 'manual', traderPlatform: trader.platform },
    );
    if (result.duplicate)
      return NextResponse.json(
        { error: 'A purchase with this order ID was already entered by hand' },
        { status: 409 },
      );
    await logAuditAction({
      request,
      actorId,
      action: 'MANUAL_EVENT_ENTERED',
      objectType: 'TRADER',
      objectId: id,
      payload: {
        eventId: result.eventId,
        type: e.type,
        amount: e.amount,
        currency: e.currency,
        orderId: e.orderId,
        note: e.note,
      },
    });
    return NextResponse.json(
      { ok: true, eventId: result.eventId, status: result.status, error: result.error },
      { status: 201 },
    );
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}
