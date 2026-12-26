/** One loyalty plan (SPEC GAM-1): the whole form saved at once, and deleting an unused draft. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { deletePlan, loyaltyErrorResponse, parseDoc, presentPlan, savePlan } from '@/lib/loyalty';
import { requirePermission, staffContext } from '@/lib/permissions';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  try {
    return NextResponse.json({ plan: await presentPlan((await params).id, currentBrandId(request)) });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const brandId = currentBrandId(request);
  const { id } = await params;
  try {
    const doc = parseDoc(await request.json().catch(() => null));
    const saved = await savePlan({ id, brandId, doc, by: staff?.userId ?? null });
    if (Object.keys(saved.changed).length)
      await logAuditAction({
        request,
        action: 'loyalty.update',
        objectType: 'loyalty_plan',
        objectId: id,
        payload: {
          name: doc.name,
          rules: saved.rules,
          effectiveFrom: saved.effectiveFrom,
          note: doc.note ?? null,
          changes: saved.changed,
        },
      });
    return NextResponse.json({
      plan: await presentPlan(id, brandId),
      rules: saved.rules,
      effectiveFrom: saved.effectiveFrom,
    });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const { id } = await params;
  try {
    const plan = await deletePlan(id, currentBrandId(request));
    await logAuditAction({
      request,
      action: 'loyalty.delete',
      objectType: 'loyalty_plan',
      objectId: id,
      payload: { name: plan.name },
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}
