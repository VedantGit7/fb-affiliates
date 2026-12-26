/**
 * Promo codes pushed to the trading platform (SPEC MTR-6), so a trader can type a partner's code
 * at checkout and the purchase comes back carrying it (attribution by promo code, TRK-7).
 *
 * The worker pushes every coupon that is new or changed since its last push, to the brand's
 * first active connector whose platform takes promo codes. A coupon never pushed and inactive is
 * not created on the platform. A failed push keeps its error for staff to see and is tried again
 * after RETRY_MINUTES, or at once when staff press "Push now" (which clears pushed_at).
 *
 * Push state is written with plain SQL so it does not move the coupon's updated_at (a coupon
 * changed after its push is what makes it due again).
 */
import type { PrismaClient } from '@fb/db';
import { findPlatform, type PlatformPromoCodes, type PromoCodeSpec } from '@fb/platforms';
import { connectorContext } from './connectors';

export const PROMO_RETRY_MINUTES = 15;

export interface PushResult {
  pushed: number;
  failed: number;
  skipped: number;
}

export async function pushPromoCodes(
  prisma: PrismaClient,
  opts: {
    now?: Date;
    fetch?: typeof fetch;
    connectorIds?: string[];
    /** Only these coupons (tests, which share the database) */
    couponIds?: string[];
    limit?: number;
  } = {},
): Promise<PushResult> {
  const now = opts.now ?? new Date();
  const result: PushResult = { pushed: 0, failed: 0, skipped: 0 };
  const connectors = await prisma.connector.findMany({
    where: {
      status: { in: ['ACTIVE', 'ERROR'] },
      ...(opts.connectorIds && { id: { in: opts.connectorIds } }),
    },
    orderBy: { createdAt: 'asc' },
  });
  const byBrand = new Map<string, (typeof connectors)[number]>();
  for (const c of connectors)
    if (findPlatform(c.platform)?.createPromoCodes && !byBrand.has(c.brandId)) byBrand.set(c.brandId, c);

  const retryBefore = new Date(now.getTime() - PROMO_RETRY_MINUTES * 60_000);
  for (const [brandId, connector] of byBrand) {
    // New or changed since the last push, or failed a while ago
    const due = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM coupons
      WHERE brand_id = ${brandId}
        AND (${opts.couponIds ?? null}::text[] IS NULL OR id = ANY(${opts.couponIds ?? null}::text[]))
        AND (pushed_at IS NULL OR updated_at > pushed_at
          OR (push_error IS NOT NULL AND pushed_at < ${retryBefore}))
      ORDER BY updated_at LIMIT ${opts.limit ?? 100}`;
    if (!due.length) continue;
    const coupons = await prisma.coupon.findMany({
      where: { id: { in: due.map((d) => d.id) } },
      include: { affiliate: { select: { referralCode: true } } },
    });
    let api: PlatformPromoCodes | undefined;
    for (const c of coupons) {
      // Pushed through another connector before: this one does not know the code's ID
      const platformId = c.pushConnectorId === connector.id ? c.platformCodeId : null;
      if (!platformId && !c.isActive) {
        await prisma.$executeRaw`
          UPDATE coupons SET pushed_at = ${now}, push_error = NULL WHERE id = ${c.id}`;
        result.skipped++;
        continue;
      }
      const spec: PromoCodeSpec = {
        code: c.code,
        discountType: c.discountType === 'FIXED' ? 'FIXED' : 'PERCENTAGE',
        value: c.discountType === 'FIXED' ? Math.round(c.discountValue * 100) : c.discountValue,
        currency: c.currency,
        maxUses: c.maxUses,
        startsAt: c.startsAt,
        expiresAt: c.expiresAt,
        active: c.isActive,
        partnerRef: c.affiliate?.referralCode ?? null,
      };
      try {
        api ??= findPlatform(connector.platform)?.createPromoCodes?.(
          connectorContext(connector, { fetch: opts.fetch }),
        );
        if (!api) throw new Error('This platform does not take promo codes');
        const saved = await api.upsert(spec, platformId);
        await prisma.$executeRaw`
          UPDATE coupons SET platform_code_id = ${saved.id}, push_connector_id = ${connector.id},
            pushed_at = ${now}, push_error = NULL
          WHERE id = ${c.id}`;
        result.pushed++;
      } catch (e) {
        const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
        await prisma.$executeRaw`
          UPDATE coupons SET pushed_at = ${now}, push_error = ${message} WHERE id = ${c.id}`;
        result.failed++;
      }
    }
  }
  return result;
}
