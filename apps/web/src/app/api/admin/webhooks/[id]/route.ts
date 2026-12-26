/**
 * One outgoing webhook (SPEC API-4). PATCH changes its name, URL, events or pause, or makes a new
 * signing secret (shown once); DELETE removes it, keeping its delivery log. Both need
 * integrations.manage and a data scope of all partners, and are audited.
 */
import { encryptWebhookSecret } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { newWebhookSecret, webhookPatch, webhookView } from '@/lib/webhooks';

type Ctx = { params: Promise<{ id: string }> };

async function find(context: Ctx) {
  const { id } = await context.params;
  return prisma.webhookEndpoint.findFirst({ where: { id, brandId: brandNow() } });
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  const w = await find(context);
  if (!w) return NextResponse.json({ error: 'Webhook not found' }, { status: 404 });
  const parsed = webhookPatch.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { rotateSecret, ...changes } = parsed.data;
  const secret = rotateSecret ? newWebhookSecret() : null;
  const updated = await prisma.webhookEndpoint.update({
    where: { id: w.id },
    data: { ...changes, ...(secret && { secretEnc: encryptWebhookSecret(w.id, secret) }) },
    include: { createdBy: { select: { name: true } } },
  });
  // Deliveries waiting for a paused webhook are skipped when their turn comes (see @fb/ingest)
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: secret ? 'webhook.secret_rotated' : 'webhook.updated',
    objectType: 'WEBHOOK',
    objectId: w.id,
    payload: {
      ...changes,
      ...(changes.url && { previousUrl: w.url }),
      ...(secret && { rotateSecret: true }),
    },
  });
  return NextResponse.json({ webhook: webhookView(updated), ...(secret && { secret }) });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  const w = await find(context);
  if (!w) return NextResponse.json({ error: 'Webhook not found' }, { status: 404 });
  await prisma.webhookEndpoint.delete({ where: { id: w.id } });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'webhook.deleted',
    objectType: 'WEBHOOK',
    objectId: w.id,
    payload: { name: w.name, url: w.url },
  });
  return NextResponse.json({ ok: true });
}
