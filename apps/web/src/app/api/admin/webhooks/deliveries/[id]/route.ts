/**
 * "Resend" a webhook delivery that failed or was skipped (SPEC API-4): fresh tries with the same
 * body and delivery ID, the first one now. Needs integrations.manage; audited.
 */
import { resendWebhookDelivery } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  const { id } = await context.params;
  const result = await resendWebhookDelivery(prisma, id);
  if (!result)
    return NextResponse.json(
      { error: 'Only a delivery that failed or was skipped, of a webhook that still exists, can be resent' },
      { status: 409 },
    );
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'webhook.delivery_resent',
    objectType: 'WEBHOOK',
    objectId: id,
    payload: { status: result.status },
  });
  return NextResponse.json({ result });
}
