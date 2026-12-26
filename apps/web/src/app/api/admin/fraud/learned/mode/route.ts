/**
 * Switch the learned fraud score off, to watching or on (BEY-11, fraud.manage); audited. On needs
 * a model trained on enough confirmed and cleared sales that did better than the rules alone.
 */
import { LearnedError, setLearnedMode } from '@fb/engine';
import { LEARNED_MODES } from '@fb/shared/learned-fraud';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { learnedView } from '@/lib/learned-fraud';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const body = z.object({ mode: z.enum(LEARNED_MODES) }).strict();

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose off, watch or on' }, { status: 400 });
  const brandId = brandNow();
  const before = (await prisma.learnedFraudSettings.findUnique({ where: { brandId } }))?.mode ?? 'off';
  try {
    await setLearnedMode(prisma, brandId, parsed.data.mode);
  } catch (e) {
    if (e instanceof LearnedError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
  if (before !== parsed.data.mode)
    await logAuditAction({
      request,
      action: 'fraud.learned_mode_changed',
      objectType: 'BRAND',
      objectId: brandId,
      payload: { from: before, to: parsed.data.mode },
    });
  return NextResponse.json({ saved: true, canManage: true, ...(await learnedView(brandId)) });
}
