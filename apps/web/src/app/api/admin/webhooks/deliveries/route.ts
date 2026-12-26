/**
 * The webhook delivery log (SPEC API-4), newest first: every try's answer, for one webhook or all,
 * filtered by status. Pages of 50 (`before` is the last ID shown). Needs integrations.view.
 */
import type { Prisma } from '@fb/db';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { DELIVERY_STATUSES, webhookDeliveryView } from '@/lib/webhooks';

const PAGE = 50;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  const q = request.nextUrl.searchParams;
  const status = q.get('status');
  const where: Prisma.WebhookDeliveryWhereInput = {
    ...(q.get('endpointId') && { endpointId: q.get('endpointId') }),
    ...(status &&
      (DELIVERY_STATUSES as readonly string[]).includes(status) && {
        status: status as (typeof DELIVERY_STATUSES)[number],
      }),
    ...(q.get('event') && { eventType: q.get('event') as string }),
  };
  const before = q.get('before');
  const cursor = before
    ? await prisma.webhookDelivery.findUnique({
        where: { id: before },
        select: { id: true, createdAt: true },
      })
    : null;
  const rows = await prisma.webhookDelivery.findMany({
    where: {
      ...where,
      ...(cursor && {
        OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
      }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: PAGE + 1,
    include: { endpoint: { select: { name: true } } },
  });
  return NextResponse.json({
    deliveries: rows.slice(0, PAGE).map(webhookDeliveryView),
    more: rows.length > PAGE,
  });
}
