/**
 * Other platform IDs for a product (SPEC MTR-7 product mapping). Events that carried one of them
 * and matched no product are linked to the product now; their report totals are worked out again.
 * Commissions already made stay as they were: run a recalculation for those dates if the
 * product changes the rates.
 */
import { addDays } from '@fb/shared/time-zone';
import { refreshDailyStats } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z.object({
  productId: z.string().min(1),
  aliases: z.array(z.string().trim().min(1).max(191)).max(50),
});

export async function PATCH(request: NextRequest) {
  const denied = requirePermission(request, 'data.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const aliases = [...new Set(parsed.data.aliases)];
  const product = await prisma.product.findUnique({ where: { id: parsed.data.productId } });
  if (!product) return NextResponse.json({ error: 'Product not found' }, { status: 404 });
  if (aliases.includes(product.externalId))
    return NextResponse.json({ error: 'That is the product’s own ID' }, { status: 400 });
  const clash = await prisma.product.findFirst({
    where: {
      brandId: product.brandId,
      id: { not: product.id },
      OR: [{ externalId: { in: aliases } }, { aliases: { hasSome: aliases } }],
    },
    select: { name: true },
  });
  if (clash)
    return NextResponse.json({ error: `One of these IDs already belongs to ${clash.name}` }, { status: 409 });

  await prisma.product.update({ where: { id: product.id }, data: { aliases } });
  const linked = aliases.length
    ? await prisma.platformEvent.findMany({
        where: { brandId: product.brandId, productId: null, productExternalId: { in: aliases } },
        select: { id: true, occurredAt: true },
      })
    : [];
  if (linked.length) {
    await prisma.platformEvent.updateMany({
      where: { id: { in: linked.map((e) => e.id) } },
      data: { productId: product.id },
    });
    const days = linked.map((e) => e.occurredAt.toISOString().slice(0, 10)).sort();
    const last = days[days.length - 1] as string;
    await refreshDailyStats(prisma, {
      range: {
        // UTC days; in the reports' zone a sale may fall on the day before or after
        from: addDays(days[0] as string, -1),
        to: addDays(last, 2),
      },
    }).catch(() => null);
  }
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'product.aliases',
    objectType: 'product',
    objectId: product.id,
    payload: { aliases, linkedEvents: linked.length },
  });
  return NextResponse.json({ ok: true, linkedEvents: linked.length });
}
