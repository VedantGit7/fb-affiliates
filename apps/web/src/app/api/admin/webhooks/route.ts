/**
 * Outgoing webhooks (SPEC API-4): GET lists them with delivery counts for the last 7 days and the
 * event types; POST adds one and shows its signing secret once. Webhooks carry every partner's
 * data, so both need a data scope of all partners; adding needs integrations.manage. Audited.
 */
import { encryptWebhookSecret } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import {
  MAX_WEBHOOKS,
  newWebhookSecret,
  webhookEventOptions,
  webhookInput,
  webhookView,
} from '@/lib/webhooks';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [endpoints, counts, last] = await Promise.all([
    prisma.webhookEndpoint.findMany({
      where: { brandId: brandNow() },
      orderBy: { createdAt: 'asc' },
      include: { createdBy: { select: { name: true } } },
    }),
    prisma.webhookDelivery.groupBy({
      by: ['endpointId', 'status'],
      where: { isTest: false, createdAt: { gte: since }, endpointId: { not: null } },
      _count: { _all: true },
    }),
    prisma.webhookDelivery.groupBy({
      by: ['endpointId'],
      where: { isTest: false, endpointId: { not: null } },
      _max: { lastAttemptAt: true },
    }),
  ]);
  const stats = (id: string) => {
    const of = (s: string) => counts.find((c) => c.endpointId === id && c.status === s)?._count._all ?? 0;
    return {
      sent: of('SENT'),
      failed: of('FAILED'),
      pending: of('PENDING'),
      lastAt: last.find((l) => l.endpointId === id)?._max.lastAttemptAt ?? null,
    };
  };
  return NextResponse.json({
    webhooks: endpoints.map((w) => webhookView(w, stats(w.id))),
    events: webhookEventOptions(),
    max: MAX_WEBHOOKS,
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  const parsed = webhookInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  if ((await prisma.webhookEndpoint.count({ where: { brandId: brandNow() } })) >= MAX_WEBHOOKS)
    return NextResponse.json({ error: `You can have up to ${MAX_WEBHOOKS} webhooks` }, { status: 409 });
  const actorId = staffContext(request)?.userId ?? null;
  const secret = newWebhookSecret();
  const created = await prisma.$transaction(async (tx) => {
    const w = await tx.webhookEndpoint.create({
      data: {
        brandId: brandNow(),
        name: parsed.data.name,
        url: parsed.data.url,
        events: parsed.data.events,
        isActive: parsed.data.isActive ?? true,
        secretEnc: 'pending',
        createdById: actorId,
      },
    });
    return tx.webhookEndpoint.update({
      where: { id: w.id },
      data: { secretEnc: encryptWebhookSecret(w.id, secret) },
      include: { createdBy: { select: { name: true } } },
    });
  });
  await logAuditAction({
    request,
    actorId: actorId ?? 'unknown',
    action: 'webhook.created',
    objectType: 'WEBHOOK',
    objectId: created.id,
    payload: { name: created.name, url: created.url, events: created.events },
  });
  // The secret is shown this once; only its encrypted form is kept
  return NextResponse.json({ webhook: webhookView(created), secret }, { status: 201 });
}
