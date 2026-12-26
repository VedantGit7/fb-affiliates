/**
 * Telling staff that a data source needs them (EVT-8): a payment that could not be recorded, a
 * dispute won at the payment provider. In-app, once per problem. A mistake in the set-up is also
 * shown on the connector, until a purchase comes in properly.
 */
import type { PrismaClient } from '@fb/db';
import { notifyStaff } from '@fb/mail';
import type { PlatformAttention } from '@fb/platforms';

export async function connectorAttention(
  prisma: PrismaClient,
  connector: { id: string; name: string },
  a: PlatformAttention,
): Promise<void> {
  if (a.setup)
    await prisma.connector.update({
      where: { id: connector.id },
      data: { lastError: a.message.slice(0, 1000) },
    });
  await notifyStaff(prisma, {
    permission: 'integrations.manage',
    affiliateId: null,
    category: 'data_sources',
    kind: 'staff.data_source',
    title: `${connector.name} needs attention`,
    body: a.message,
    url: '/admin/integrations',
    dedupeKey: `connector:${connector.id}:${a.key}`,
  });
}

/** A purchase came in properly: the set-up problem shown on the connector is over. */
export async function connectorRecovered(
  prisma: PrismaClient,
  connector: { id: string; lastError: string | null },
): Promise<void> {
  if (connector.lastError)
    await prisma.connector.update({ where: { id: connector.id }, data: { lastError: null } });
}
