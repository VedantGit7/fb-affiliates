/**
 * Settles IB commissions now (SPEC IB-7), or works out what would change (dryRun). The worker
 * does this for the last 3 ended days on its timer; staff run it for older days after a rate
 * or assignment change (a recalculation, up to 92 days back). Only the difference from what
 * was paid is written, so running it twice changes nothing. commissions.adjust, every partner
 * in scope, audited unless dry.
 */
import { IB_MAX_DAYS, settleIbDays } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { badRequest } from '@/lib/ib-plans';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date like 2026-12-01'),
    planId: z.string().min(1).max(64).optional(),
    affiliateId: z.string().min(1).max(64).optional(),
    dryRun: z.boolean().default(true),
  })
  .strict();

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'commissions.adjust');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const s = parsed.data;
  const from = new Date(`${s.from}T00:00:00Z`);
  const now = new Date();
  if (Number.isNaN(from.getTime()) || from >= now)
    return NextResponse.json({ error: 'from: a day that has ended' }, { status: 400 });
  if (now.getTime() - from.getTime() > (IB_MAX_DAYS + 1) * 86_400_000)
    return NextResponse.json({ error: `from: at most ${IB_MAX_DAYS} days back` }, { status: 400 });
  const rows = await settleIbDays(prisma, {
    brandId: brandNow(),
    from,
    now,
    planId: s.planId,
    affiliateId: s.affiliateId,
    dryRun: s.dryRun,
  });
  const changed = rows.filter((r) => r.deltaCents !== 0);
  const names = new Map(
    (
      await prisma.affiliate.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.affiliateId))] } },
        select: { id: true, referralCode: true },
      })
    ).map((a) => [a.id, a.referralCode]),
  );
  if (!s.dryRun) {
    const staff = staffContext(request);
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'ib.settle',
      objectType: 'ib_plan',
      objectId: s.planId ?? 'all',
      payload: {
        from: s.from,
        affiliateId: s.affiliateId ?? null,
        changed: changed.length,
        deltaCents: changed.reduce((n, r) => n + r.deltaCents, 0),
      },
    });
  }
  return NextResponse.json({
    dryRun: s.dryRun,
    rows: rows.map((r) => ({ ...r, referralCode: names.get(r.affiliateId) ?? null })),
    changed: changed.length,
    deltaCents: changed.reduce((n, r) => n + r.deltaCents, 0),
  });
}
