/**
 * "Send test" (SPEC API-4): a sample event of the chosen type, signed with the webhook's secret,
 * sent now and not retried, so staff see the answer at once. Needs integrations.manage.
 */
import { sendTestWebhook } from '@fb/ingest';
import { isWebhookEventType } from '@fb/shared/webhooks';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  const { id } = await context.params;
  const w = await prisma.webhookEndpoint.findFirst({
    where: { id, brandId: brandNow() },
    select: { id: true, events: true },
  });
  if (!w) return NextResponse.json({ error: 'Webhook not found' }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { type?: unknown } | null;
  const type = body?.type ?? w.events[0];
  if (!isWebhookEventType(type)) return NextResponse.json({ error: 'Unknown event type' }, { status: 400 });
  return NextResponse.json({ result: await sendTestWebhook(prisma, w.id, type) });
}
