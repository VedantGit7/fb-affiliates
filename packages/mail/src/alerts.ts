/**
 * Staff alerts in Slack and Discord (SPEC BEY-16). notifyStaff queues one message per channel that
 * wants the category, in the caller's transaction; the worker sends them, with retries. A channel
 * is for a team, so it gets what staff who see every partner would get.
 */

import { type Prisma, type PrismaClient, workingBrand } from '@fb/db';
import {
  ALERT_CATEGORIES,
  type AlertKind,
  alertUrlProblem,
  type ChatMessage,
  discordBody,
  slackBody,
} from '@fb/shared/chat-alerts';
import type { NotificationCategory } from '@fb/shared/notifications';
import { decryptSecret, encryptSecret } from '@fb/shared/secret-box';
import { logger } from '@fb/telemetry/log';
import { appUrl } from './layout';
import { createNotification, staffToNotify } from './notices';

const log = logger('alerts');

type Db = PrismaClient | Prisma.TransactionClient;

export const ALERT_BACKOFF_MINUTES = [1, 5, 30, 120] as const;
const TIMEOUT_MS = 10_000;
const LEASE_MS = 2 * 60_000;
const KEEP_DAYS = 30;

const context = (channelId: string) => `alert_channel:${channelId}`;
export const encryptAlertUrl = (channelId: string, url: string) => encryptSecret(url, context(channelId));

export interface StaffAlert {
  category: NotificationCategory;
  title: string;
  body?: string | null;
  /** A path of this app */
  url?: string | null;
  dedupeKey?: string | null;
  now?: Date;
}

/** Queues a message for every channel that wants the category. Returns how many. */
export async function queueStaffAlert(db: Db, a: StaffAlert, brandId = workingBrand()): Promise<number> {
  if (!ALERT_CATEGORIES.includes(a.category)) return 0;
  const channels = await db.alertChannel.findMany({
    where: { brandId, isActive: true, categories: { has: a.category } },
    select: { id: true },
  });
  if (!channels.length) return 0;
  const now = a.now ?? new Date();
  const made = await db.alertMessage.createMany({
    data: channels.map((c) => ({
      channelId: c.id,
      category: a.category,
      title: a.title.slice(0, 200),
      body: a.body?.trim().slice(0, 500) || null,
      url: a.url?.startsWith('/') && !a.url.startsWith('//') ? a.url.slice(0, 500) : null,
      dedupeKey: a.dedupeKey ? `${c.id}:${a.dedupeKey}`.slice(0, 260) : null,
      nextAttemptAt: now,
      createdAt: now,
    })),
    skipDuplicates: true,
  });
  return made.count;
}

export interface AlertResult {
  ok: boolean;
  error: string | null;
  /** Worth trying again */
  retryable: boolean;
  retryAfterMs: number | null;
}

/** One message to one channel, now. The address never appears in an error. */
export async function sendChatMessage(
  channel: { id: string; kind: AlertKind; urlEnc: string },
  message: ChatMessage,
  opts: { fetch?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<AlertResult> {
  const no = (error: string, retryable: boolean, retryAfterMs: number | null = null): AlertResult => ({
    ok: false,
    error,
    retryable,
    retryAfterMs,
  });
  let url: string;
  try {
    url = decryptSecret(channel.urlEnc, context(channel.id));
  } catch {
    return no('The saved address cannot be read. Enter it again.', false);
  }
  const problem = alertUrlProblem(channel.kind, url, opts.env);
  if (problem) return no(problem, false);
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(channel.kind === 'SLACK' ? slackBody(message) : discordBody(message)),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    return no(
      e instanceof Error && e.name === 'TimeoutError' ? 'no answer in time' : 'could not connect',
      true,
    );
  }
  await res.body?.cancel().catch(() => {});
  if (res.ok) return { ok: true, error: null, retryable: false, retryAfterMs: null };
  if (res.status === 429) {
    const s = Number(res.headers.get('retry-after'));
    return no(
      'too many messages at once',
      true,
      Number.isFinite(s) && s > 0 ? Math.min(s, 3600) * 1000 : null,
    );
  }
  if ([401, 403, 404, 410].includes(res.status))
    return no(`The channel’s address does not work any more (HTTP ${res.status}). Make a new one.`, false);
  return no(`HTTP ${res.status}`, res.status >= 500 || res.status === 408);
}

export interface AlertRun {
  sent: number;
  retrying: number;
  failed: number;
  skipped: number;
}

/** The worker: sends the alerts that are due, and deletes old ones. */
export async function deliverDueAlerts(
  prisma: PrismaClient,
  opts: {
    now?: Date;
    limit?: number;
    fetch?: typeof fetch;
    env?: Record<string, string | undefined>;
    /** Only these channels' (tests) */
    channelIds?: string[];
  } = {},
): Promise<AlertRun> {
  const out: AlertRun = { sent: 0, retrying: 0, failed: 0, skipped: 0 };
  const now = opts.now ?? new Date();
  const only = opts.channelIds ?? null;
  const claimed = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE alert_messages SET next_attempt_at = ${new Date(now.getTime() + LEASE_MS)}
    WHERE id IN (
      SELECT id FROM alert_messages WHERE status = 'PENDING' AND next_attempt_at <= ${now}
        AND (${only}::text[] IS NULL OR channel_id = ANY(${only}::text[]))
      ORDER BY next_attempt_at, created_at LIMIT ${opts.limit ?? 60} FOR NO KEY UPDATE SKIP LOCKED)
    RETURNING id`;
  if (claimed.length) {
    const due = await prisma.alertMessage.findMany({
      where: { id: { in: claimed.map((c) => c.id) } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { channel: true },
    });
    /** A channel that said "wait" or did not answer gets nothing more in this run */
    const waiting = new Map<string, { until: Date; error: string }>();
    for (const m of due) {
      const save = (data: Prisma.AlertMessageUpdateManyMutationInput) =>
        prisma.alertMessage.updateMany({ where: { id: m.id, status: 'PENDING' }, data });
      if (!m.channel.isActive) {
        out.skipped++;
        await save({ status: 'SKIPPED', error: 'The channel is paused', nextAttemptAt: null });
        continue;
      }
      const hold = waiting.get(m.channelId);
      if (hold) {
        out.retrying++;
        await save({ nextAttemptAt: hold.until, error: hold.error });
        continue;
      }
      const r = await sendChatMessage(
        m.channel,
        { title: m.title, body: m.body, link: m.url && `${appUrl()}${m.url}` },
        opts,
      );
      const attempts = m.attempts + 1;
      const wait = ALERT_BACKOFF_MINUTES[attempts - 1];
      if (r.ok) {
        out.sent++;
        await save({ status: 'SENT', attempts, sentAt: now, nextAttemptAt: null, error: null });
      } else if (r.retryable && wait) {
        out.retrying++;
        const until = new Date(now.getTime() + (r.retryAfterMs ?? wait * 60_000));
        waiting.set(m.channelId, { until, error: r.error as string });
        await save({ attempts, nextAttemptAt: until, error: r.error });
      } else {
        out.failed++;
        await save({ status: 'FAILED', attempts, nextAttemptAt: null, error: r.error });
        await tellStaff(prisma, m.channel, r.error, now);
      }
    }
  }
  await prisma.alertMessage.deleteMany({
    where: {
      createdAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) },
      ...(only && { channelId: { in: only } }),
    },
  });
  return out;
}

/** In the app only, once a day: the channel itself cannot be told. */
async function tellStaff(
  prisma: PrismaClient,
  c: { id: string; name: string },
  error: string | null,
  now: Date,
) {
  try {
    for (const userId of await staffToNotify(prisma, 'integrations.manage', null))
      await createNotification(prisma, {
        userId,
        category: 'webhooks',
        kind: 'staff.alert_failing',
        title: `Alerts to “${c.name}” are failing`,
        body: error,
        url: '/admin/integrations?tab=alerts',
        dedupeKey: `alert_failing:${c.id}:${now.toISOString().slice(0, 10)}:${userId}`,
        now,
      });
  } catch (e) {
    log.error('could not notify staff', e);
  }
}
