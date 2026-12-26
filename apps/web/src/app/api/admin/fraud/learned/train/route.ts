/** Train a new learned fraud model now (BEY-11, fraud.manage), on the sales staff decided; audited. */
import { trainModel } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { learnedView } from '@/lib/learned-fraud';
import { limitByKey } from '@/lib/limits';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const brandId = brandNow();
  const limited = await limitByKey(
    `brand:${brandId}`,
    'learnedTrain',
    'Training was started many times this hour. Try again later.',
  );
  if (limited) return limited;
  const r = await trainModel(prisma, brandId, { trigger: 'staff', userId: staff?.userId ?? null });
  if (!r.ok) return NextResponse.json({ error: r.reason }, { status: 409 });
  await logAuditAction({
    request,
    action: 'fraud.learned_trained',
    objectType: 'BRAND',
    objectId: brandId,
    payload: { modelId: r.modelId, version: r.version, becameActive: r.becameActive },
  });
  return NextResponse.json({ trained: r, canManage: true, ...(await learnedView(brandId)) });
}
