/**
 * One sync run of a connector (SPEC MTR-3, MTR-5, MTR-8): products first, then everything that
 * changed since the last run (with an overlap, so nothing on the boundary is missed: events are
 * idempotent, so seeing one twice is harmless). FULL re-reads everything. A run queued with a
 * start date (staff "sync again from", MTR-7) reads from that date instead. Closed trades come
 * last (MTR-4), so their traders and accounts exist.
 */

import type { Prisma, PrismaClient, SyncKind } from '@fb/db';
import { connectorContext, ingestEvent, storeTrades } from '@fb/ingest';
import { findPlatform } from '@fb/platforms';
import { logger } from '@fb/telemetry/log';

/** How far back an incremental run starts before the last successful run. */
export const OVERLAP_MS = 10 * 60_000;
const MAX_ERRORS = 20;

export interface SyncOptions {
  now?: () => Date;
  /** For tests: how the adapter reaches the platform. */
  fetch?: typeof fetch;
  log?: Pick<Console, 'info' | 'warn' | 'error'>;
}

interface Counts {
  products: { fetched: number; created: number; updated: number };
  events: { fetched: number; created: number; duplicate: number; failed: number };
  byStatus: Record<string, number>;
  trades?: { fetched: number; created: number; updated: number; waitingForRate: number };
}

/** Creates a run and executes it at once (used by "sync now" in tests and the CLI). */
export async function syncConnector(
  prisma: PrismaClient,
  connectorId: string,
  kind: SyncKind,
  triggeredBy: string,
  opts: SyncOptions = {},
) {
  const run = await prisma.syncRun.create({ data: { connectorId, kind, triggeredBy, status: 'RUNNING' } });
  return executeRun(prisma, run.id, opts);
}

/** Executes a RUNNING run (claimed by the worker or just created). Never throws. */
export async function executeRun(prisma: PrismaClient, runId: string, opts: SyncOptions = {}) {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? logger('sync');
  const run = await prisma.syncRun.findUniqueOrThrow({ where: { id: runId }, include: { connector: true } });
  const connector = run.connector;
  const counts: Counts = {
    products: { fetched: 0, created: 0, updated: 0 },
    events: { fetched: 0, created: 0, duplicate: 0, failed: 0 },
    byStatus: {},
  };
  const errors: { record: string; message: string }[] = [];
  const to = now();
  // A start date given when the run was queued wins; FULL and a first run read everything
  const from = run.rangeFrom
    ? run.rangeFrom
    : run.kind === 'FULL' || !connector.lastSyncAt
      ? null
      : new Date(connector.lastSyncAt.getTime() - OVERLAP_MS);

  const finish = async (status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED', fatal?: string) => {
    const ok = status !== 'FAILED';
    if (fatal) errors.unshift({ record: 'run', message: fatal });
    await prisma.$transaction([
      prisma.syncRun.update({
        where: { id: runId },
        data: {
          status,
          rangeFrom: from,
          rangeTo: to,
          counts: counts as unknown as Prisma.InputJsonValue,
          errors: errors.slice(0, MAX_ERRORS),
          finishedAt: now(),
        },
      }),
      prisma.connector.update({
        where: { id: connector.id },
        data: ok
          ? { lastSyncAt: to, lastError: null, ...(connector.status === 'ERROR' && { status: 'ACTIVE' }) }
          : { lastError: fatal?.slice(0, 1000) ?? 'sync failed', status: 'ERROR' },
      }),
    ]);
    log.info(
      `${connector.name}: ${run.kind} sync ${status.toLowerCase()} (${counts.events.created} new events, ${counts.events.duplicate} already received)`,
    );
    return { runId, status, counts, errors };
  };

  try {
    const adapter = findPlatform(connector.platform);
    if (!adapter?.createSync) return await finish('FAILED', `platform "${connector.platform}" has no sync`);
    const sync = adapter.createSync(connectorContext(connector, { fetch: opts.fetch }));

    // Products (MTR-5)
    for (const p of await sync.products()) {
      counts.products.fetched++;
      const data = {
        name: p.name.slice(0, 200),
        type: p.type,
        steps: p.steps ?? null,
        accountSize: p.accountSize ?? null,
        priceCents: p.priceCents,
        currency: p.currency,
        active: p.active,
      };
      const key = { brandId_externalId: { brandId: connector.brandId, externalId: p.externalId } };
      const existing = await prisma.product.findUnique({ where: key, select: { id: true } });
      if (existing) {
        await prisma.product.update({ where: key, data });
        counts.products.updated++;
      } else {
        await prisma.product.create({
          data: { ...data, brandId: connector.brandId, externalId: p.externalId },
        });
        counts.products.created++;
      }
    }

    // Events, oldest kinds first (the adapter yields sign-ups before purchases)
    const ctx = {
      brandId: connector.brandId,
      source: connector.platform,
      connectorId: connector.id,
      traderPlatform: connector.platform,
    };
    for await (const batch of sync.changes({ from, to })) {
      for (const ev of batch) {
        counts.events.fetched++;
        try {
          const r = await ingestEvent(prisma, ev, ctx, { now: now() });
          if (r.duplicate) counts.events.duplicate++;
          else {
            counts.events.created++;
            counts.byStatus[r.status] = (counts.byStatus[r.status] ?? 0) + 1;
          }
        } catch (e) {
          counts.events.failed++;
          if (errors.length < MAX_ERRORS) {
            errors.push({
              record: `${ev.type} ${ev.externalId}`,
              message: e instanceof Error ? e.message : String(e),
            });
          }
        }
      }
    }
    // Closed trades (MTR-4)
    if (sync.trades) {
      counts.trades = { fetched: 0, created: 0, updated: 0, waitingForRate: 0 };
      for await (const batch of sync.trades({ from, to })) {
        try {
          const r = await storeTrades(prisma, batch, {
            brandId: connector.brandId,
            platform: connector.platform,
          });
          for (const k of ['fetched', 'created', 'updated', 'waitingForRate'] as const)
            counts.trades[k] += r[k];
        } catch (e) {
          counts.trades.fetched += batch.length;
          if (errors.length < MAX_ERRORS)
            errors.push({
              record: `trades (${batch.length})`,
              message: e instanceof Error ? e.message : String(e),
            });
        }
      }
    }
    return await finish(counts.events.failed || errors.length ? 'PARTIAL' : 'SUCCEEDED');
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log.error(`${connector.name}: sync failed: ${message}`);
    return finish('FAILED', message);
  }
}
