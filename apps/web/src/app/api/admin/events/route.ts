/**
 * The event log (SPEC EVT-10): every event from every platform, newest first, with filters.
 * The stored payload is fetched one event at a time (events/<id>).
 */
import type { EventStatus, EventType, Prisma } from '@fb/db';
import { EVENT_TYPES } from '@fb/platforms';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const STATUSES = ['RECEIVED', 'PROCESSED', 'UNATTRIBUTED', 'IGNORED', 'FAILED'] as const;

const querySchema = z.object({
  status: z.enum(STATUSES).optional(),
  type: z.enum(EVENT_TYPES).optional(),
  connectorId: z.string().max(64).optional(),
  // Trader, order or event ID (exact)
  q: z.string().trim().max(128).optional(),
  // Purchases of products not in the catalogue yet (MTR-5)
  unmapped: z.enum(['1']).optional(),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'events.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid filter' }, { status: 400 });
  const f = parsed.data;

  const where: Prisma.PlatformEventWhereInput = {
    ...(f.status && { status: f.status as EventStatus }),
    ...(f.type && { type: f.type as EventType }),
    ...(f.connectorId && { connectorId: f.connectorId }),
    ...(f.unmapped && { productExternalId: { not: null }, productId: null }),
    ...(f.q && { OR: [{ externalId: f.q }, { traderExternalId: f.q }, { orderId: f.q }, { id: f.q }] }),
  };
  const rows = await prisma.platformEvent.findMany({
    where,
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
    take: f.limit + 1,
    ...(f.cursor && { cursor: { id: f.cursor }, skip: 1 }),
    select: {
      id: true,
      source: true,
      connectorId: true,
      type: true,
      externalId: true,
      orderId: true,
      traderExternalId: true,
      productExternalId: true,
      productId: true,
      affiliateId: true,
      affiliate: { select: { referralCode: true, user: { select: { name: true } } } },
      amountCents: true,
      currency: true,
      netBaseCents: true,
      coupon: true,
      isFirstPurchase: true,
      occurredAt: true,
      receivedAt: true,
      status: true,
      error: true,
    },
  });
  const more = rows.length > f.limit;
  const events = more ? rows.slice(0, f.limit) : rows;
  const counts = await prisma.platformEvent.groupBy({ by: ['status'], _count: { _all: true } });
  return NextResponse.json({
    events,
    nextCursor: more ? events[events.length - 1].id : null,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
  });
}
