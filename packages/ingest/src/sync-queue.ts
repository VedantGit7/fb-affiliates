import type { PrismaClient } from '@fb/db';

/**
 * Queues a sync run unless one is already queued or running for the connector. Used by the
 * worker's schedule and by "Sync now" in the admin; the advisory lock makes two clicks (or two
 * workers) queue one run.
 */
export async function queueSyncRun(
  prisma: PrismaClient,
  connectorId: string,
  kind: 'INCREMENTAL' | 'FULL',
  triggeredBy: string,
  /** Read from this time instead of the last sync (staff "sync again from a date", MTR-7) */
  from?: Date,
) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sync:${connectorId}`}))`;
    const busy = await tx.syncRun.count({ where: { connectorId, status: { in: ['QUEUED', 'RUNNING'] } } });
    if (busy) return null;
    return tx.syncRun.create({
      data: { connectorId, kind, status: 'QUEUED', triggeredBy, ...(from && { rangeFrom: from }) },
    });
  });
}
