/**
 * News and offers to a segment of partners (SPEC COMM-2). The checks are in
 * @fb/shared/broadcasts; this is the database side:
 *
 * - audience(db, …)         the partners in a segment, within what the sending staff member may see
 * - runBroadcasts(prisma)   the worker: starts what is due and queues the emails, a batch per tick
 * - cancelBroadcast         stops one: nobody who has not got it yet will
 *
 * The recipients are fixed when sending starts and each is queued once, so a worker that stops
 * half-way picks up where it was. The emails go through the normal outbox (retries, log, "turned
 * off by the partner"), marked bulk: they leave after all other emails.
 */
import { randomBytes } from 'node:crypto';
import { type BroadcastStatus, Prisma, type PrismaClient, staffScopeWhere } from '@fb/db';
import {
  type BroadcastContent,
  parseBroadcastContent,
  parseSegment,
  type Segment,
  type SegmentRule,
  textFor,
} from '@fb/shared/broadcasts';
import { resolveStaffPermissions, STAFF_ROLES } from '@fb/shared/permissions';
import { addDays, localDay } from '@fb/shared/time-zone';
import { queueEmail } from './outbox';

type Db = PrismaClient | Prisma.TransactionClient;

/** Emails queued per broadcast and tick. Sending has its own pace (deliverDueEmails). */
const BATCH = 500;

// ─── Who gets it ─────────────────────────────────────────────────────

const MEASURE: Record<SegmentRule['measure'], Prisma.Sql> = {
  clicks: Prisma.sql`SUM(clicks)`,
  signups: Prisma.sql`SUM(signups)`,
  sales: Prisma.sql`SUM(purchases + resets)`,
  netSalesCents: Prisma.sql`SUM(revenue_cents - refund_cents)`,
  commissionCents: Prisma.sql`SUM(commission_cents - reversed_cents)`,
};

/**
 * The partners in a segment, oldest first. `staffId`: only those this staff member may see.
 * Results come from the report totals, so they are as fresh as the reports (a few minutes).
 */
export async function audience(
  db: Db,
  segment: Segment,
  opts: { brandId: string; staffId: string; now?: Date },
): Promise<string[]> {
  const orNone = (field: 'partnerGroupId' | 'managerId', ids: string[]): Prisma.AffiliateWhereInput[] => {
    if (!ids.length) return [];
    const real = ids.filter((id) => id !== 'none');
    return [
      {
        OR: [
          ...(real.length ? [{ [field]: { in: real } }] : []),
          ...(ids.includes('none') ? [{ [field]: null }] : []),
        ],
      },
    ];
  };
  const scope = await staffScopeWhere(db, opts.staffId);
  const rows = await db.affiliate.findMany({
    where: {
      brandId: opts.brandId,
      status: { in: segment.statuses },
      user: { role: 'AFFILIATE' },
      AND: [
        ...(scope ? [scope] : []),
        ...orNone('partnerGroupId', segment.groupIds),
        ...orNone('managerId', segment.managerIds),
        ...(segment.tags.length ? [{ tags: { hasSome: segment.tags } }] : []),
        ...(segment.countries.length ? [{ country: { in: segment.countries } }] : []),
      ],
    },
    select: { id: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  let ids = rows.map((r) => r.id);
  const now = opts.now ?? new Date();
  const { statsTimeZone: zone } = await db.brand.findUniqueOrThrow({
    where: { id: opts.brandId },
    select: { statsTimeZone: true },
  });
  for (const r of segment.rules) {
    if (!ids.length) break;
    // The last N days include today, as in the reports
    const from = r.days ? addDays(localDay(now, zone), 1 - r.days) : null;
    const totals = await db.$queryRaw<{ id: string; v: bigint | number }[]>`
      SELECT affiliate_id AS id, ${MEASURE[r.measure]}::bigint AS v FROM daily_stats
      WHERE affiliate_id = ANY(${ids}::text[]) AND (${from}::date IS NULL OR day >= ${from}::date)
      GROUP BY affiliate_id`;
    const by = new Map(totals.map((t) => [t.id, Number(t.v)]));
    ids = ids.filter((id) => {
      const v = by.get(id) ?? 0;
      return r.op === 'gte' ? v >= r.value : v <= r.value;
    });
  }
  return ids;
}

// ─── Sending ─────────────────────────────────────────────────────────

/** What one partner's email (kind program_news) is made from. */
export function broadcastEmailData(
  b: { id: string; content: BroadcastContent; actionUrl: string | null },
  to: { name: string; referralCode: string; locale: string },
): { locale: string; data: Record<string, unknown> } {
  const { locale, text } = textFor(b.content, to.locale);
  return {
    locale,
    data: {
      broadcastId: b.id,
      name: to.name,
      referralCode: to.referralCode,
      text: { ...text, actionUrl: b.actionUrl },
    },
  };
}

const mayStillSend = async (db: Db, userId: string | null): Promise<boolean> => {
  const u =
    userId &&
    (await db.user.findUnique({
      where: { id: userId },
      select: { role: true, status: true, staffRole: true },
    }));
  if (!u || u.role !== 'ADMIN' || u.status !== 'ACTIVE' || !u.staffRole) return false;
  const custom = Object.hasOwn(STAFF_ROLES, u.staffRole)
    ? []
    : await db.staffRole.findMany({
        select: {
          key: true,
          label: true,
          description: true,
          permissions: true,
          includes: true,
          excludes: true,
        },
      });
  return resolveStaffPermissions(u.staffRole, custom).has('broadcasts.send');
};

export interface BroadcastRun {
  started: number;
  queued: number;
  finished: number;
  failed: number;
}

/** The worker: starts the broadcasts that are due, then queues the next batch of each. */
export async function runBroadcasts(
  prisma: PrismaClient,
  opts: { now?: Date; ids?: string[]; batch?: number } = {},
): Promise<BroadcastRun> {
  const now = opts.now ?? new Date();
  const only = opts.ids ? { id: { in: opts.ids } } : {};
  const out: BroadcastRun = { started: 0, queued: 0, finished: 0, failed: 0 };

  const due = await prisma.broadcast.findMany({
    where: { ...only, status: 'SCHEDULED', scheduledAt: { lte: now } },
    orderBy: { scheduledAt: 'asc' },
    select: { id: true },
  });
  for (const { id } of due) {
    const problem = await start(prisma, id, now);
    if (problem === undefined) continue; // another worker has it, or it was cancelled just now
    if (problem) out.failed++;
    else out.started++;
  }

  const sending = await prisma.broadcast.findMany({
    where: { ...only, status: 'SENDING' },
    orderBy: { startedAt: 'asc' },
  });
  for (const b of sending) {
    const parsed = parseBroadcastContent(b.content, b.actionUrl);
    if ('error' in parsed) continue; // checked when it started
    const waiting = await prisma.broadcastRecipient.findMany({
      where: { broadcastId: b.id, queuedAt: null },
      orderBy: { affiliateId: 'asc' },
      take: opts.batch ?? BATCH,
      select: {
        affiliateId: true,
        affiliate: {
          select: {
            userId: true,
            referralCode: true,
            user: { select: { name: true, email: true, locale: true, status: true } },
          },
        },
      },
    });
    for (const r of waiting)
      if (await queueOne(prisma, { ...b, content: parsed.content }, r, now)) out.queued++;
    if (waiting.length < (opts.batch ?? BATCH)) {
      const done = await prisma.broadcast.updateMany({
        where: { id: b.id, status: 'SENDING', recipients: { none: { queuedAt: null } } },
        data: { status: 'SENT', finishedAt: now },
      });
      out.finished += done.count;
    }
  }
  return out;
}

/** Fixes the recipients. Undefined: not ours to start; a text: why it was cancelled; null: started. */
async function start(prisma: PrismaClient, id: string, now: Date): Promise<string | null | undefined> {
  return prisma.$transaction(
    async (tx) => {
      const claimed = await tx.broadcast.updateMany({
        where: { id, status: 'SCHEDULED' },
        data: { status: 'SENDING', startedAt: now },
      });
      if (!claimed.count) return undefined;
      const b = await tx.broadcast.findUniqueOrThrow({ where: { id } });
      const stop = async (error: string) => {
        await tx.broadcast.update({
          where: { id },
          data: { status: 'CANCELLED', error, startedAt: null, finishedAt: now },
        });
        return error;
      };
      const segment = parseSegment(b.segment);
      const content = parseBroadcastContent(b.content, b.actionUrl);
      if ('error' in segment) return stop(segment.error);
      if ('error' in content) return stop(content.error);
      if (!(await mayStillSend(tx, b.sentById)))
        return stop('The person who sent it may no longer send news to partners');
      const ids = await audience(tx, segment.segment, {
        brandId: b.brandId,
        staffId: b.sentById as string,
        now,
      });
      if (!ids.length) return stop('No partner was in the segment when it was due');
      await tx.broadcastRecipient.createMany({
        data: ids.map((affiliateId) => ({
          broadcastId: id,
          affiliateId,
          token: randomBytes(24).toString('base64url'),
        })),
        skipDuplicates: true,
      });
      return null;
    },
    { timeout: 60_000 },
  );
}

async function queueOne(
  prisma: PrismaClient,
  b: { id: string; content: BroadcastContent; actionUrl: string | null },
  r: {
    affiliateId: string;
    affiliate: {
      userId: string;
      referralCode: string;
      user: { name: string; email: string; locale: string; status: string };
    };
  },
  now: Date,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // Locks the recipient against a second worker, and the broadcast against being cancelled now
    const [mine] = await tx.$queryRaw<{ ok: number }[]>`
      SELECT 1 AS ok FROM broadcast_recipients r JOIN broadcasts b ON b.id = r.broadcast_id
      WHERE r.broadcast_id = ${b.id} AND r.affiliate_id = ${r.affiliateId}
        AND r.queued_at IS NULL AND b.status = 'SENDING'
      FOR NO KEY UPDATE OF r SKIP LOCKED`;
    if (!mine) return false;
    const { user, userId, referralCode } = r.affiliate;
    // Closed or rejected since sending started: not a partner any more
    const gone = user.status === 'TERMINATED' || user.status === 'REJECTED';
    const { locale, data } = broadcastEmailData(b, { ...user, referralCode });
    const emailId = gone
      ? null
      : await queueEmail(tx, {
          kind: 'program_news',
          to: user.email,
          userId,
          affiliateId: r.affiliateId,
          data,
          locale,
          bulk: true,
          dedupeKey: `broadcast:${b.id}:${r.affiliateId}`,
          now,
        });
    await tx.broadcastRecipient.update({
      where: { broadcastId_affiliateId: { broadcastId: b.id, affiliateId: r.affiliateId } },
      data: { queuedAt: now, emailId },
    });
    return !!emailId;
  });
}

/**
 * Stops a broadcast that is scheduled or being sent. Emails already sent cannot be taken back;
 * the rest are not sent. Returns how many emails were stopped, or null when it was not running.
 * Also for one whose emails are all queued but not all sent (SENT with emails waiting).
 */
export async function cancelBroadcast(prisma: PrismaClient, id: string, now = new Date()) {
  return prisma.$transaction(
    async (tx) => {
      const stoppable: BroadcastStatus[] = ['SCHEDULED', 'SENDING', 'SENT'];
      const [b] = await tx.$queryRaw<{ status: BroadcastStatus }[]>`
        SELECT status::text AS status FROM broadcasts WHERE id = ${id} FOR NO KEY UPDATE`;
      if (!b || !stoppable.includes(b.status)) return null;
      const waiting = await tx.broadcastRecipient.deleteMany({ where: { broadcastId: id, queuedAt: null } });
      const emails = await tx.emailMessage.updateMany({
        where: { status: 'QUEUED', broadcastRecipient: { broadcastId: id } },
        data: { status: 'SKIPPED', error: 'Cancelled by staff', nextAttemptAt: null },
      });
      if (b.status === 'SENT' && !emails.count) return null;
      // Under the bell only for those who got the email
      await tx.$executeRaw`
        DELETE FROM notifications n USING broadcast_recipients r, email_messages e
        WHERE r.broadcast_id = ${id} AND e.id = r.email_id AND e.status <> 'SENT'
          AND n.dedupe_key = 'email:broadcast:' || ${id} || ':' || r.affiliate_id`;
      await tx.broadcast.update({
        where: { id },
        data: { status: 'CANCELLED', error: 'Cancelled by staff', finishedAt: now },
      });
      return waiting.count + emails.count;
    },
    { timeout: 60_000 },
  );
}
