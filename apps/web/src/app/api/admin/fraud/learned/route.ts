/**
 * The learned fraud score (BEY-11). GET: its settings, models and how it compares with staff
 * decisions (fraud.review). PUT: the settings (fraud.manage), checked and audited; the mode is
 * changed at ./mode, the model at ./model, and training at ./train.
 */
import { learnedSettingsProblem } from '@fb/shared/learned-fraud';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { learnedView } from '@/lib/learned-fraud';
import { can, requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.review');
  if (denied) return denied;
  return NextResponse.json({ canManage: can(request, 'fraud.manage'), ...(await learnedView(brandNow())) });
}

const body = z
  .object({
    maxPoints: z.number(),
    reviewScore: z.number(),
    minConfirmed: z.number(),
    minCleared: z.number(),
    trainEveryDays: z.number(),
    signals: z.array(z.string().max(40)).max(40),
  })
  .strict();

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const problem = learnedSettingsProblem(parsed.data);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const brandId = brandNow();
  const data = { ...parsed.data, signals: [...new Set(parsed.data.signals)] };
  const before = await prisma.learnedFraudSettings.findUnique({ where: { brandId } });
  await prisma.learnedFraudSettings.upsert({
    where: { brandId },
    create: { brandId, ...data },
    update: data,
  });
  await logAuditAction({
    request,
    action: 'fraud.learned_settings_changed',
    objectType: 'BRAND',
    objectId: brandId,
    payload: {
      before: before
        ? {
            maxPoints: before.maxPoints,
            reviewScore: before.reviewScore,
            minConfirmed: before.minConfirmed,
            minCleared: before.minCleared,
            trainEveryDays: before.trainEveryDays,
            signals: before.signals,
          }
        : null,
      after: data,
    },
  });
  return NextResponse.json({ saved: true, canManage: true, ...(await learnedView(brandId)) });
}
