/**
 * Events that did not go through cleanly (SPEC MTR-7 data operations): failed, waiting (no rate
 * yet, a refund before its purchase), unattributed (no partner found) and processed with a
 * product we do not know (map it under Field mapping).
 */
import type { Prisma } from '@fb/db';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const VIEWS = {
  failed: { status: 'FAILED' },
  waiting: { status: 'RECEIVED' },
  unattributed: { status: 'UNATTRIBUTED' },
  'unknown-product': {
    productId: null,
    productExternalId: { not: null },
    status: { in: ['PROCESSED', 'UNATTRIBUTED'] },
  },
} satisfies Record<string, Prisma.PlatformEventWhereInput>;
type View = keyof typeof VIEWS;
const PAGE_SIZE = 50;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'events.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const sp = request.nextUrl.searchParams;
  const view = (sp.get('view') ?? 'failed') as View;
  if (!(view in VIEWS)) return NextResponse.json({ error: 'Unknown view' }, { status: 400 });
  const page = Math.max(1, Number(sp.get('page')) || 1);
  const where = VIEWS[view] as Prisma.PlatformEventWhereInput;
  const [counts, total, rows] = await Promise.all([
    Promise.all(
      (Object.keys(VIEWS) as View[]).map(
        async (v) =>
          [
            v,
            await prisma.platformEvent.count({ where: VIEWS[v] as Prisma.PlatformEventWhereInput }),
          ] as const,
      ),
    ),
    prisma.platformEvent.count({ where }),
    prisma.platformEvent.findMany({
      where,
      orderBy: { occurredAt: 'desc' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        type: true,
        source: true,
        status: true,
        externalId: true,
        traderId: true,
        traderExternalId: true,
        productExternalId: true,
        amountCents: true,
        currency: true,
        coupon: true,
        occurredAt: true,
        receivedAt: true,
        error: true,
        connector: { select: { name: true } },
      },
    }),
  ]);
  return NextResponse.json({
    view,
    counts: Object.fromEntries(counts),
    total,
    page,
    pageSize: PAGE_SIZE,
    rows: rows.map((r) => ({ ...r, connector: r.connector?.name ?? null })),
  });
}
