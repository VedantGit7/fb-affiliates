/**
 * One recalculation run (SPEC MTR-7): its preview, and applying it. Applying works the changes out
 * again and refuses (409) if anything differs from the preview; applying twice changes nothing.
 */
import { applyRecalculation, RecalculationError } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { presentRun, runInclude } from '@/lib/recalculations';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'commissions.adjust');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const { id } = await params;
  const run = await prisma.recalculationRun.findUnique({ where: { id }, include: runInclude });
  if (!run) return NextResponse.json({ error: 'Recalculation not found' }, { status: 404 });
  return NextResponse.json({ run: await presentRun(run, true) });
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'commissions.adjust');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const { id } = await params;
  const parsed = z
    .object({ action: z.literal('apply') })
    .strict()
    .safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'action must be "apply"' }, { status: 400 });
  try {
    const result = await applyRecalculation(prisma, id, staff?.userId ?? null);
    if (!result.alreadyApplied)
      await logAuditAction({
        request,
        actorId: staff?.userId ?? 'unknown',
        action: 'recalculation.apply',
        objectType: 'recalculation_run',
        objectId: id,
        payload: {
          written: result.written,
          deltaCents: result.deltaCents,
          reversed: result.reversed,
          tiers: result.tiers,
        },
      });
    const run = await prisma.recalculationRun.findUniqueOrThrow({ where: { id }, include: runInclude });
    return NextResponse.json({ result, run: await presentRun(run, true) });
  } catch (e) {
    if (e instanceof RecalculationError)
      return NextResponse.json(
        { error: e.message, code: e.code },
        { status: e.code === 'not_found' ? 404 : e.code === 'changed' ? 409 : 400 },
      );
    throw e;
  }
}
