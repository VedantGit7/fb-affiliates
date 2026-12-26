/**
 * Recalculation from a date (SPEC MTR-7). Staff fix a plan or an attribution, then re-run the
 * engine over the events since a date:
 *
 *   previewRecalculation  works out, event by event in time order, what each processed purchase,
 *                         reset, milestone and trader payout earns now under the plan in force,
 *                         compares it with what was made (the sum over the commission's
 *                         revisions), and stores the differences as a PREVIEW run with a
 *                         fingerprint. Nothing else is written.
 *   applyRecalculation    works it all out again under the partners' locks, refuses if anything
 *                         differs from the preview, then writes each difference as a correction:
 *                         a commission of the same kind on the same event with the next revision
 *                         (either sign), which goes through the hold and the payment cycle like
 *                         any other. Refunds are applied to the corrections, and ended tier
 *                         periods are settled again.
 *
 * Applying twice returns the first result; a new preview after an apply finds nothing to change.
 * A kind staff rejected on an event is left alone. Tier adjustments, bounties and loyalty bonuses
 * are not recalculated (tiers are settled again, the rest stays paid). A loyalty level's extra rate
 * is: at the level the partner had when the sale happened.
 */
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@fb/db';
import { type EventRow, lineSource, planEvent, reconcileOrder } from './apply';
import { addDays } from './calc';
import { createOverrides } from './overrides';
import { periodOf } from './tier-rules';
import { settleTierPeriods } from './tiers';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const EVENT_TYPES = ['SIGNUP', 'PURCHASE', 'RESET', 'CHALLENGE_PASSED', 'FUNDED', 'TRADER_PAYOUT'] as const;
const RECALCULATED_KINDS = [
  'CPA',
  'REVSHARE',
  'MILESTONE',
  'PAYOUT_DEDUCTION',
  'BOOST',
  'CPL',
  'LOYALTY',
] as const;
/** How many changes the stored summary lists (the fingerprint covers all of them) */
const SUMMARY_CHANGES = 200;
/** A recalculation looks at this many events at most */
export const RECALC_MAX_EVENTS = 20_000;

export interface RecalcScope {
  brandId: string;
  fromDate: Date;
  toDate?: Date | null;
  affiliateId?: string | null;
  planId?: string | null;
}

export interface RecalcChange {
  eventId: string;
  eventType: string;
  occurredAt: string;
  affiliateId: string;
  kind: string;
  planId: string | null;
  currentCents: number;
  targetCents: number;
  deltaCents: number;
}

export interface RecalcResult {
  events: number;
  changes: RecalcChange[];
  deltaCents: number;
  /** Kinds left alone, with why */
  skipped: { eventId: string; kind: string; reason: string }[];
  fingerprint: string;
}

export interface RecalcSummary {
  byAffiliate: { affiliateId: string; changes: number; deltaCents: number }[];
  byKind: { kind: string; changes: number; deltaCents: number }[];
  changes: RecalcChange[];
  more: number;
  skipped: number;
}

export class RecalculationError extends Error {
  constructor(
    readonly code: 'not_found' | 'changed' | 'too_many_events',
    message: string,
  ) {
    super(message);
  }
}

/** What re-running the engine over the scope would change (no writes). */
export async function computeRecalculation(db: Db, scope: RecalcScope): Promise<RecalcResult> {
  const events = await db.platformEvent.findMany({
    where: {
      brandId: scope.brandId,
      status: 'PROCESSED',
      // Held or rejected in fraud review: they earn nothing (FRD-3)
      OR: [{ reviewStatus: null }, { reviewStatus: 'APPROVED' }],
      type: { in: [...EVENT_TYPES] },
      affiliateId: scope.affiliateId ? scope.affiliateId : { not: null },
      occurredAt: { gte: scope.fromDate, ...(scope.toDate && { lt: scope.toDate }) },
    },
    orderBy: [{ occurredAt: 'asc' }, { receivedAt: 'asc' }, { id: 'asc' }],
    take: RECALC_MAX_EVENTS + 1,
  });
  if (events.length > RECALC_MAX_EVENTS)
    throw new RecalculationError(
      'too_many_events',
      `more than ${RECALC_MAX_EVENTS} events in that range; pick a later date, an end date or one partner`,
    );

  const pending = new Map<string, Map<string, number>>();
  const changes: RecalcChange[] = [];
  const skipped: RecalcResult['skipped'] = [];
  let looked = 0;
  for (const ev of events) {
    const existing = await db.commission.findMany({
      where: { eventId: ev.id, tierLevel: 0, kind: { in: [...RECALCULATED_KINDS] } },
      select: { kind: true, amountCents: true, status: true, planId: true },
    });
    const planned = await planEvent(db, ev, { recalc: { pending } });
    const planId = planned.plan?.id ?? existing[0]?.planId ?? null;
    if (scope.planId && planId !== scope.planId && !existing.some((c) => c.planId === scope.planId)) continue;
    looked++;

    const current = new Map<string, { cents: number; refused: boolean }>();
    for (const c of existing) {
      const g = current.get(c.kind as string) ?? { cents: 0, refused: false };
      if (c.status === 'REJECTED' || c.status === 'CANCELLED') g.refused = true;
      else g.cents += c.amountCents;
      current.set(c.kind as string, g);
    }
    const target = new Map<string, number>();
    for (const line of planned.lines) target.set(line.kind, (target.get(line.kind) ?? 0) + line.amountCents);

    for (const kind of new Set([...current.keys(), ...target.keys()])) {
      const now = current.get(kind) ?? { cents: 0, refused: false };
      if (now.refused) {
        skipped.push({ eventId: ev.id, kind, reason: 'staff rejected this commission' });
        continue;
      }
      const want = target.get(kind) ?? 0;
      const delta = want - now.cents;
      if (delta === 0) continue;
      changes.push({
        eventId: ev.id,
        eventType: ev.type,
        occurredAt: ev.occurredAt.toISOString(),
        affiliateId: ev.affiliateId as string,
        kind,
        planId,
        currentCents: now.cents,
        targetCents: want,
        deltaCents: delta,
      });
      // Later events see this one as already corrected
      const kinds = pending.get(ev.id) ?? new Map<string, number>();
      kinds.set(kind, (kinds.get(kind) ?? 0) + delta);
      pending.set(ev.id, kinds);
    }
  }
  return {
    events: looked,
    changes,
    deltaCents: changes.reduce((s, c) => s + c.deltaCents, 0),
    skipped,
    fingerprint: fingerprint(changes),
  };
}

function fingerprint(changes: readonly RecalcChange[]): string {
  const h = createHash('sha256');
  for (const c of changes)
    h.update(`${c.eventId}|${c.kind}|${c.planId ?? ''}|${c.currentCents}|${c.targetCents}\n`);
  return h.digest('hex');
}

function summarise(r: RecalcResult): RecalcSummary {
  const by = <K extends string>(key: (c: RecalcChange) => K) => {
    const m = new Map<K, { changes: number; deltaCents: number }>();
    for (const c of r.changes) {
      const g = m.get(key(c)) ?? { changes: 0, deltaCents: 0 };
      g.changes++;
      g.deltaCents += c.deltaCents;
      m.set(key(c), g);
    }
    return [...m];
  };
  return {
    byAffiliate: by((c) => c.affiliateId)
      .map(([affiliateId, g]) => ({ affiliateId, ...g }))
      .sort((a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents)),
    byKind: by((c) => c.kind).map(([kind, g]) => ({ kind, ...g })),
    changes: r.changes.slice(0, SUMMARY_CHANGES),
    more: Math.max(0, r.changes.length - SUMMARY_CHANGES),
    skipped: r.skipped.length,
  };
}

/** Works out the changes and stores them as a PREVIEW run. */
export async function previewRecalculation(
  prisma: PrismaClient,
  scope: RecalcScope,
  by: string | null,
): Promise<{ id: string; result: RecalcResult }> {
  const result = await computeRecalculation(prisma, scope);
  const run = await prisma.recalculationRun.create({
    data: {
      brandId: scope.brandId,
      fromDate: scope.fromDate,
      toDate: scope.toDate ?? null,
      affiliateId: scope.affiliateId ?? null,
      planId: scope.planId ?? null,
      events: result.events,
      changes: result.changes.length,
      deltaCents: result.deltaCents,
      summary: summarise(result) as unknown as Prisma.InputJsonObject,
      fingerprint: result.fingerprint,
      createdById: by,
    },
    select: { id: true },
  });
  return { id: run.id, result };
}

export interface ApplyRecalcResult {
  id: string;
  alreadyApplied: boolean;
  written: number;
  deltaCents: number;
  reversed: number;
  tiers: number;
}

/**
 * Writes a previewed run. Refuses (RecalculationError 'changed') if working it out again under
 * the partners' locks gives anything else than the preview: preview again and check.
 */
export async function applyRecalculation(
  prisma: PrismaClient,
  runId: string,
  by: string | null,
  opts: { now?: Date } = {},
): Promise<ApplyRecalcResult> {
  const now = opts.now ?? new Date();
  const out = await prisma.$transaction(
    async (tx) => {
      const run = await tx.recalculationRun.findUnique({ where: { id: runId } });
      if (!run) throw new RecalculationError('not_found', 'no such recalculation');
      // One apply at a time per run
      await tx.$queryRaw`SELECT id FROM recalculation_runs WHERE id = ${runId} FOR NO KEY UPDATE`;
      const fresh = await tx.recalculationRun.findUniqueOrThrow({ where: { id: runId } });
      if (fresh.status === 'APPLIED') {
        const written = await tx.commission.count({ where: { recalculationId: runId } });
        return {
          result: {
            id: runId,
            alreadyApplied: true,
            written,
            deltaCents: fresh.deltaCents,
            reversed: 0,
            tiers: 0,
          },
          touched: [] as { affiliateId: string; at: Date }[],
        };
      }
      const scope: RecalcScope = {
        brandId: run.brandId,
        fromDate: run.fromDate,
        toDate: run.toDate,
        affiliateId: run.affiliateId,
        planId: run.planId,
      };
      // Lock the partners in scope (in id order) against payment approval and tier settlement
      const affiliates = scope.affiliateId
        ? [scope.affiliateId]
        : (
            await tx.platformEvent.findMany({
              where: {
                brandId: scope.brandId,
                status: 'PROCESSED',
                OR: [{ reviewStatus: null }, { reviewStatus: 'APPROVED' }],
                type: { in: [...EVENT_TYPES] },
                affiliateId: { not: null },
                occurredAt: { gte: scope.fromDate, ...(scope.toDate && { lt: scope.toDate }) },
              },
              distinct: ['affiliateId'],
              select: { affiliateId: true },
            })
          ).map((e) => e.affiliateId as string);
      for (const id of [...affiliates].sort())
        await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${id} FOR NO KEY UPDATE`;

      const r = await computeRecalculation(tx, scope);
      if (r.fingerprint !== run.fingerprint)
        throw new RecalculationError(
          'changed',
          'events or commissions changed since the preview; preview again and check the changes',
        );

      const byEvent = new Map<string, RecalcChange[]>();
      for (const c of r.changes) byEvent.set(c.eventId, [...(byEvent.get(c.eventId) ?? []), c]);
      let written = 0;
      let reversed = 0;
      const touched: { affiliateId: string; at: Date }[] = [];
      for (const [eventId, list] of byEvent) {
        const ev = (await tx.platformEvent.findUniqueOrThrow({ where: { id: eventId } })) as EventRow;
        const planned = await planEvent(tx, ev, { recalc: { pending: new Map() } });
        const affiliate = await tx.affiliate.findUniqueOrThrow({
          where: { id: ev.affiliateId as string },
          select: { userId: true },
        });
        const brand = await tx.brand.findUniqueOrThrow({
          where: { id: ev.brandId },
          select: { commissionHoldDays: true },
        });
        const made: string[] = [];
        for (const c of list) {
          const last = await tx.commission.findFirst({
            where: { eventId, tierLevel: 0, kind: c.kind as never },
            orderBy: { revision: 'desc' },
            select: {
              revision: true,
              planId: true,
              planVersion: true,
              traderId: true,
              calc: true,
              loyaltyPlanId: true,
              loyaltyLevelId: true,
            },
          });
          const line = planned.lines.find((l) => l.kind === c.kind);
          const holdDays = planned.plan ? planned.holdDays : brand.commissionHoldDays;
          const maturesAt = addDays(ev.occurredAt, holdDays);
          const planId = planned.plan?.id ?? last?.planId ?? null;
          const row = await tx.commission.create({
            data: {
              brandId: ev.brandId,
              affiliateId: ev.affiliateId as string,
              userId: planned.userId ?? affiliate.userId,
              eventId,
              traderId: planned.traderId ?? last?.traderId ?? ev.traderId,
              planId,
              planVersion: planned.plan?.version ?? last?.planVersion ?? null,
              tierLevel: 0,
              kind: c.kind as never,
              revision: last ? last.revision + 1 : 0,
              amountCents: c.deltaCents,
              baseCents: line?.baseCents ?? null,
              rate: line?.rate ?? 0,
              maturesAt,
              status: maturesAt <= now ? 'READY' : 'PENDING',
              recalculationId: runId,
              ...lineSource(c.kind, planned),
              // Nothing is due for the level any more: the correction names the one it takes back
              ...(c.kind === 'LOYALTY' &&
                last &&
                !line && { loyaltyPlanId: last.loyaltyPlanId, loyaltyLevelId: last.loyaltyLevelId }),
              reason: `recalculation: ${c.currentCents} → ${c.targetCents}`,
              calc: {
                ...(line?.calc ?? {}),
                recalculation: runId,
                wasCents: c.currentCents,
                nowCents: c.targetCents,
                holdDays,
              } as Prisma.InputJsonObject,
            },
            select: { id: true },
          });
          made.push(row.id);
          written++;
        }
        // The masters' overrides follow the correction (MT-2), before refunds are applied to both
        await createOverrides(tx, made);
        if (ev.type === 'PURCHASE') reversed += (await reconcileOrder(tx, ev, null, now)).length;
        touched.push({ affiliateId: ev.affiliateId as string, at: ev.occurredAt });
      }
      await tx.recalculationRun.update({
        where: { id: runId },
        data: { status: 'APPLIED', appliedById: by, appliedAt: now },
      });
      return {
        result: { id: runId, alreadyApplied: false, written, deltaCents: r.deltaCents, reversed, tiers: 0 },
        touched,
      };
    },
    { timeout: 300_000, maxWait: 30_000 },
  );

  // Ended tier periods the corrections fall in are settled again (each partner, each period once)
  const seen = new Set<string>();
  let tiers = 0;
  for (const t of out.touched)
    for (const period of ['MONTH', 'QUARTER'] as const) {
      const key = `${t.affiliateId}|${periodOf(t.at, period).key}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const settled = await settleTierPeriods(prisma, {
        now,
        affiliateId: t.affiliateId,
        periodKey: periodOf(t.at, period).key,
      });
      tiers += settled.filter((s) => s.adjustmentCents !== 0).length;
    }
  return { ...out.result, tiers };
}
