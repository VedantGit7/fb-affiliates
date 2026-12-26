/**
 * Payment cycles (SPEC FIN-2): the list with totals per payment status, and running a cycle now:
 * the monthly and weekly ones that are due (as the worker does), or an ad hoc one.
 */
import { randomBytes } from 'node:crypto';
import { adhocLabel, closeCycle, closeDueCycles } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { createCycleSchema } from '@/lib/payments';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const limit = Math.min(Math.max(Number(request.nextUrl.searchParams.get('limit')) || 50, 1), 200);
  const cycles = await prisma.paymentCycle.findMany({
    where: { brandId: brandNow() },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
    include: { createdBy: { select: { name: true } } },
  });
  const totals = await prisma.payment.groupBy({
    by: ['cycleId', 'status'],
    where: { cycleId: { in: cycles.map((c) => c.id) } },
    _count: { _all: true },
    _sum: { commissionCents: true, amountBaseCents: true },
  });
  return NextResponse.json({
    cycles: cycles.map((c) => ({
      id: c.id,
      frequency: c.frequency,
      label: c.label,
      cutoff: c.cutoff,
      status: c.status,
      createdBy: c.createdBy?.name ?? (c.createdById ? null : 'Scheduler'),
      createdAt: c.createdAt,
      closedAt: c.closedAt,
      byStatus: Object.fromEntries(
        totals
          .filter((t) => t.cycleId === c.id)
          .map((t) => [
            t.status,
            {
              count: t._count._all,
              commissionCents: t._sum.commissionCents ?? 0,
              amountCents: t._sum.amountBaseCents ?? 0,
            },
          ]),
      ),
    })),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.approve');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const parsed = createCycleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Invalid cycle', issues: parsed.error.issues }, { status: 400 });
  const now = new Date();
  let affiliateIds: string[] | undefined;
  if (parsed.data.kind === 'adhoc' && parsed.data.affiliates) {
    const keys = parsed.data.affiliates;
    const found = await prisma.affiliate.findMany({
      where: {
        brandId: brandNow(),
        OR: [{ id: { in: keys } }, { referralCode: { in: keys.map((k) => k.toUpperCase()) } }],
      },
      select: { id: true, referralCode: true },
    });
    const missing = keys.filter((k) => !found.some((a) => a.id === k || a.referralCode === k.toUpperCase()));
    if (missing.length)
      return NextResponse.json({ error: `Unknown affiliates: ${missing.join(', ')}` }, { status: 400 });
    affiliateIds = found.map((a) => a.id);
  }
  const results =
    parsed.data.kind === 'due'
      ? await closeDueCycles(prisma, { now, brandIds: [brandNow()] })
      : [
          await closeCycle(prisma, {
            brandId: brandNow(),
            frequency: 'ADHOC',
            // Several ad hoc cycles can be run in the same minute
            label: `${adhocLabel(now)}-${randomBytes(2).toString('hex')}`,
            cutoff: parsed.data.cutoff && parsed.data.cutoff < now ? parsed.data.cutoff : now,
            affiliateIds,
            by: staff?.userId ?? null,
            now,
          }),
        ];
  const created = results.filter((r) => r.created);
  for (const r of created)
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'payment_cycle.create',
      objectType: 'payment_cycle',
      objectId: r.cycleId,
      payload: { kind: parsed.data.kind, payments: r.payments },
    });
  return NextResponse.json({ cycles: created }, { status: created.length ? 201 : 200 });
}
