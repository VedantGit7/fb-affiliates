/**
 * Field mapping (SPEC MTR-7): where each connector reads the click or partner code from, the
 * products and the other platform IDs mapped to them, and product IDs events carried that match
 * no product yet.
 */
import { findPlatform } from '@fb/platforms';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'events.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const [connectors, products, unknown] = await Promise.all([
    prisma.connector.findMany({
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, platform: true, status: true, settings: true, lastSyncAt: true },
    }),
    prisma.product.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, externalId: true, name: true, aliases: true, active: true },
    }),
    prisma.platformEvent.groupBy({
      by: ['productExternalId'],
      where: { productId: null, productExternalId: { not: null } },
      _count: { _all: true },
      _max: { occurredAt: true },
      orderBy: { _count: { productExternalId: 'desc' } },
      take: 100,
    }),
  ]);
  return NextResponse.json({
    connectors: connectors.map((c) => {
      const p = findPlatform(c.platform);
      const own = (c.settings as { attributionFields?: string[] } | null)?.attributionFields ?? null;
      return {
        id: c.id,
        name: c.name,
        platform: p?.name ?? c.platform,
        status: c.status,
        lastSyncAt: c.lastSyncAt,
        hasSync: !!p?.createSync,
        defaultFields: p?.attributionFields ?? [],
        attributionFields: own,
      };
    }),
    products,
    unknownProducts: unknown.map((u) => ({
      externalId: u.productExternalId as string,
      events: u._count._all,
      lastSeen: u._max.occurredAt,
    })),
  });
}
