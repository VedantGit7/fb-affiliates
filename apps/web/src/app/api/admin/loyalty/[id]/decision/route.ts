/** A second person approves or rejects a plan's start or a change of its rules (COM-13, GAM-1). */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { decideVersion, loyaltyErrorResponse, presentPlan } from '@/lib/loyalty';
import { requirePermission, staffContext } from '@/lib/permissions';

const schema = z
  .object({
    versionId: z.string().min(1).max(60),
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(500).nullish(),
  })
  .strict();

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.approve');
  if (denied) return denied;
  const by = staffContext(request)?.userId ?? null;
  const brandId = currentBrandId(request);
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const d = parsed.data;
  try {
    const r = await decideVersion({
      planId: id,
      brandId,
      versionId: d.versionId,
      action: d.decision,
      by,
      note: d.note,
    });
    const plan = await presentPlan(id, brandId);
    await logAuditAction({
      request,
      action: `loyalty.${d.decision}`,
      objectType: 'loyalty_plan',
      objectId: id,
      payload: {
        name: plan?.name,
        versionId: d.versionId,
        start: r.start,
        from: r.effectiveFrom,
        note: d.note,
      },
    });
    return NextResponse.json({ plan });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}
