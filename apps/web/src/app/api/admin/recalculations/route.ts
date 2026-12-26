/**
 * Recalculation from a date (SPEC MTR-7): the runs so far, and a new preview. A preview writes
 * nothing but the run; applying it is POST /api/admin/recalculations/[id].
 */
import { previewRecalculation, RecalculationError } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { resolveTarget } from '@/lib/plans-db';
import { prisma } from '@/lib/prisma';
import { presentRun, runInclude } from '@/lib/recalculations';

const schema = z
  .object({
    fromDate: z.coerce.date(),
    toDate: z.coerce.date().nullish(),
    /** ID or referral code */
    affiliate: z.string().trim().min(1).max(64).nullish(),
    planId: z.string().min(1).max(64).nullish(),
  })
  .strict()
  .refine((s) => !s.toDate || s.toDate > s.fromDate, { message: 'the end must be after the start' });

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'commissions.adjust');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const [runs, plans, brand] = await Promise.all([
    prisma.recalculationRun.findMany({
      where: { brandId: brandNow() },
      include: runInclude,
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.commissionPlan.findMany({
      where: { brandId: brandNow() },
      select: { id: true, name: true, status: true },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    }),
    prisma.brand.findUniqueOrThrow({ where: { id: brandNow() }, select: { baseCurrency: true } }),
  ]);
  return NextResponse.json({
    runs: await Promise.all(runs.map((r) => presentRun(r, false))),
    plans,
    baseCurrency: brand.baseCurrency,
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'commissions.adjust');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  const p = parsed.data;
  if (p.fromDate > new Date())
    return NextResponse.json({ error: 'the start is in the future' }, { status: 400 });
  let affiliateId: string | null = null;
  if (p.affiliate) {
    const t = await resolveTarget('affiliate', p.affiliate);
    if ('error' in t) return NextResponse.json({ error: t.error }, { status: 404 });
    affiliateId = t.id;
  }
  if (p.planId && !(await prisma.commissionPlan.count({ where: { id: p.planId, brandId: brandNow() } })))
    return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
  try {
    const { id, result } = await previewRecalculation(
      prisma,
      {
        brandId: brandNow(),
        fromDate: p.fromDate,
        toDate: p.toDate ?? null,
        affiliateId,
        planId: p.planId ?? null,
      },
      staff?.userId ?? null,
    );
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'recalculation.preview',
      objectType: 'recalculation_run',
      objectId: id,
      payload: {
        fromDate: p.fromDate.toISOString(),
        toDate: p.toDate?.toISOString() ?? null,
        affiliateId,
        planId: p.planId ?? null,
        events: result.events,
        changes: result.changes.length,
        deltaCents: result.deltaCents,
      },
    });
    const run = await prisma.recalculationRun.findUniqueOrThrow({ where: { id }, include: runInclude });
    return NextResponse.json({ run: await presentRun(run, true) }, { status: 201 });
  } catch (e) {
    if (e instanceof RecalculationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
