/**
 * Choose the learned fraud model that scores sales (BEY-11, fraud.manage); going back is choosing
 * an older one. While the score is on, the model must qualify. Audited.
 */
import { LearnedError, useModel } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { learnedView } from '@/lib/learned-fraud';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const body = z.object({ modelId: z.string().min(1).max(40) }).strict();

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose a model' }, { status: 400 });
  const brandId = brandNow();
  const before =
    (await prisma.learnedFraudSettings.findUnique({ where: { brandId } }))?.activeModelId ?? null;
  let version: number;
  try {
    version = (await useModel(prisma, brandId, parsed.data.modelId)).version;
  } catch (e) {
    if (e instanceof LearnedError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
  if (before !== parsed.data.modelId)
    await logAuditAction({
      request,
      action: 'fraud.learned_model_used',
      objectType: 'BRAND',
      objectId: brandId,
      payload: { from: before, to: parsed.data.modelId, version },
    });
  return NextResponse.json({ saved: true, canManage: true, ...(await learnedView(brandId)) });
}
