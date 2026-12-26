/**
 * Starting, ending and taking back (SPEC GAM-1): start now or on a day, end now, on a day or not
 * at all, and withdraw a start or a change that does not count yet.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { decideVersion, endPlan, loyaltyErrorResponse, presentPlan, startPlan } from '@/lib/loyalty';
import { requirePermission, staffContext } from '@/lib/permissions';

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), at: z.coerce.date().nullish() }).strict(),
  z.object({ action: z.literal('end'), at: z.union([z.literal('now'), z.null(), z.coerce.date()]) }).strict(),
  z.object({ action: z.literal('withdraw'), versionId: z.string().min(1).max(60) }).strict(),
]);

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const by = staffContext(request)?.userId ?? null;
  const brandId = currentBrandId(request);
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const a = parsed.data;
  try {
    let result: string = a.action;
    if (a.action === 'start') result = await startPlan({ id, brandId, at: a.at ?? null, by });
    else if (a.action === 'end') await endPlan({ id, brandId, at: a.at });
    else await decideVersion({ planId: id, brandId, versionId: a.versionId, action: 'withdraw', by });
    const plan = await presentPlan(id, brandId);
    await logAuditAction({
      request,
      action: `loyalty.${a.action}`,
      objectType: 'loyalty_plan',
      objectId: id,
      payload: {
        name: plan?.name,
        result,
        startsAt: plan?.startsAt ?? null,
        endsAt: plan?.endsAt ?? null,
        ...(a.action === 'withdraw' && { versionId: a.versionId }),
      },
    });
    return NextResponse.json({ plan, result });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}
