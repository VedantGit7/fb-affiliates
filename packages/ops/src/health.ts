/**
 * System health (BEY-22): the state of every part, from what the parts wrote about themselves
 * (heartbeats, sync runs, queues, the nightly check). Reading it changes nothing; incidents.ts
 * turns a bad state into an incident and tells staff.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { JOBS, type JobKey, SERVICES, type ServiceName } from '@fb/db/heartbeats';
import { activeTransport, providerUsage } from '@fb/mail';
import { findPlatform } from '@fb/platforms';
import { localInstall } from '@fb/shared/start-settings';

export type HealthStatus = 'ok' | 'warn' | 'down' | 'off' | 'unknown';
export type HealthGroup = 'programs' | 'delivery' | 'data_sources' | 'checks' | 'backups' | 'jobs';

export interface HealthItem {
  key: string;
  group: HealthGroup;
  label: string;
  status: HealthStatus;
  /** One plain sentence */
  summary: string;
  /** When it last did its work */
  lastAt: Date | null;
  /** A page of this app where staff can act on it */
  url?: string | null;
  brandId?: string | null;
  /** Not an incident: shown only (somebody is already told another way) */
  quiet?: boolean;
  /** Bad because this other part is down: staff hear about that one only */
  because?: string;
  /** Waiting in a queue */
  waiting?: number;
  /** A program: the version (commit) it runs; null when its image did not record one */
  version?: string | null;
  /** A program on several servers that run different versions */
  versions?: string[];
}

type Env = Record<string, string | undefined>;
const MIN = 60_000;
/** A program that said nothing for this long has stopped (it speaks twice a minute) */
export const SERVICE_SILENT_MS = 3 * MIN;
const JOB_SILENT_MS = 15 * MIN;
/** How long a job may run before it counts as stuck; some read or add up everything */
const JOB_STUCK_MS = 15 * MIN;
const LONG_JOBS: Partial<Record<JobKey, number>> = {
  sync: 90 * MIN,
  // Rebuilding every day of a busy year goes month by month and took about an hour (step 5.3)
  report_totals: 120 * MIN,
  integrity: 60 * MIN,
};
export const QUEUE_LATE_MS = 15 * MIN;

export function ago(from: Date, now: Date): string {
  const m = Math.max(0, Math.round((now.getTime() - from.getTime()) / MIN));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.round(h / 24)} days ago`;
}
const since = (from: Date, now: Date) => ago(from, now).replace(/ ago$/, '').replace('just now', 'a moment');
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

type Beat = Prisma.SystemHeartbeatGetPayload<object>;
const flag = (b: Beat, key: string) => (b.info as Record<string, unknown> | null)?.[key] === true;
const versionOf = (b: Beat) => {
  const v = (b.info as Record<string, unknown> | null)?.version;
  return typeof v === 'string' && v ? v : null;
};

/** Each program's state, with the version its running servers report (6.69) */
function services(beats: Beat[], now: Date): HealthItem[] {
  return serviceStates(beats, now).map((item) => {
    const mine = beats
      .filter((b) => b.kind === 'SERVICE' && `service:${b.name}` === item.key)
      .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
    const alive = mine.filter(
      (b) => !flag(b, 'stopped') && now.getTime() - b.lastAt.getTime() < SERVICE_SILENT_MS,
    );
    const running = alive.length ? alive : mine.slice(0, 1);
    const vs = [...new Set(running.map(versionOf).filter((v): v is string => !!v))];
    if (vs.length > 1)
      return {
        ...item,
        version: vs[0],
        versions: vs,
        summary: `${item.summary}; its servers run different versions`,
      };
    return { ...item, version: vs[0] ?? null };
  });
}

function serviceStates(beats: Beat[], now: Date): HealthItem[] {
  return (Object.keys(SERVICES) as ServiceName[]).map((name) => {
    const mine = beats
      .filter((b) => b.kind === 'SERVICE' && b.name === name)
      .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
    const base = { key: `service:${name}`, group: 'programs' as const, label: SERVICES[name] };
    if (!mine.length)
      return { ...base, status: 'down', summary: 'Has not started on this installation yet', lastAt: null };
    const alive = mine.filter(
      (b) => !flag(b, 'stopped') && now.getTime() - b.lastAt.getTime() < SERVICE_SILENT_MS,
    );
    const newest = mine[0];
    if (!alive.length) {
      const stopped = flag(newest, 'stopped');
      // A restart takes a moment: say so only when it lasts
      if (stopped && now.getTime() - newest.lastAt.getTime() < SERVICE_SILENT_MS)
        return { ...base, status: 'ok', summary: 'Restarting', lastAt: newest.lastAt };
      return {
        ...base,
        status: 'down',
        summary: `${stopped ? 'Was stopped' : 'Stopped answering'} ${ago(newest.lastAt, now)}`,
        lastAt: newest.lastAt,
      };
    }
    // Another server of the same program that stopped without being told to, in the last day
    const lost = mine.filter(
      (b) => !alive.includes(b) && !flag(b, 'stopped') && now.getTime() - b.lastAt.getTime() < 24 * 60 * MIN,
    );
    const up = alive[0].startedAt ? `Running for ${since(alive[0].startedAt, now)}` : 'Running';
    if (lost.length)
      return {
        ...base,
        status: 'warn',
        summary: `${lost.length} of ${alive.length + lost.length} servers stopped answering ${ago(lost[0].lastAt, now)}`,
        lastAt: newest.lastAt,
      };
    return {
      ...base,
      status: 'ok',
      summary: alive.length > 1 ? `${up}, on ${alive.length} servers` : up,
      lastAt: newest.lastAt,
    };
  });
}

function jobs(beats: Beat[], down: (s: ServiceName) => boolean, now: Date): HealthItem[] {
  const out: HealthItem[] = [];
  for (const key of Object.keys(JOBS) as JobKey[]) {
    const b = beats.find((x) => x.key === `job:${key}`);
    const runs: ServiceName = key === 'scheduled_reports' ? 'web' : 'worker';
    const base = {
      key: `job:${key}`,
      group: 'jobs' as const,
      label: JOBS[key],
      ...(down(runs) && { because: `service:${runs}` }),
    };
    if (!b) {
      out.push({ ...base, status: 'unknown', summary: 'Has not run yet', lastAt: null });
      continue;
    }
    const lastAt = b.lastOkAt ?? b.lastAt;
    const work = b.lastWorkAt ? `last had work ${ago(b.lastWorkAt, now)}` : 'had nothing to do yet';
    if (flag(b, 'off'))
      out.push({ ...base, status: 'off', summary: 'Turned off in the server settings', lastAt: null });
    else if (flag(b, 'running') && b.startedAt && now.getTime() - b.startedAt.getTime() > 2 * MIN) {
      const stuck = now.getTime() - b.startedAt.getTime() > (LONG_JOBS[key] ?? JOB_STUCK_MS);
      out.push({
        ...base,
        status: stuck ? 'down' : 'ok',
        summary: `${stuck ? 'Stuck: running' : 'Running'} for ${since(b.startedAt, now)}`,
        lastAt,
      });
    } else if (
      !flag(b, 'running') &&
      now.getTime() - b.lastAt.getTime() > Math.max(JOB_SILENT_MS, (b.everySeconds ?? 0) * 3000)
    )
      out.push({ ...base, status: 'down', summary: `Last ran ${ago(b.lastAt, now)}`, lastAt });
    else if (b.failures >= 3)
      out.push({
        ...base,
        status: b.failures >= 20 ? 'down' : 'warn',
        summary: `Failed ${b.failures} times in a row: ${b.lastError ?? 'unknown error'}`,
        lastAt,
      });
    else out.push({ ...base, status: 'ok', summary: `Runs; ${work}`, lastAt });
  }
  // The jobs run one after the other, so one that takes long holds up the rest: if it is stuck,
  // staff hear about that one
  const busy = beats.find((b) => b.kind === 'JOB' && flag(b, 'running') && b.name !== 'scheduled_reports');
  if (busy)
    for (const j of out)
      if (j.key !== busy.key && j.status === 'down' && j.key !== 'job:scheduled_reports')
        j.because ??= busy.key;
  return out;
}

interface QueueRow {
  waiting: number;
  oldest: Date | null;
  last_sent: Date | null;
  failed_hour: number;
}

async function queues(
  prisma: PrismaClient,
  beats: Beat[],
  workerDown: boolean,
  env: Env,
  now: Date,
): Promise<HealthItem[]> {
  const late = new Date(now.getTime() - QUEUE_LATE_MS);
  const hour = new Date(now.getTime() - 60 * MIN);
  const isOff = (job: JobKey) => beats.some((b) => b.key === `job:${job}` && flag(b, 'off'));
  const [[email], [postbacks], [webhooks], [alerts], [payouts], [events], [leads]] = await Promise.all([
    prisma.$queryRaw<QueueRow[]>`
      SELECT COUNT(*) FILTER (WHERE status = 'QUEUED' AND NOT bulk)::int AS waiting,
        MIN(next_attempt_at) FILTER (WHERE status = 'QUEUED' AND NOT bulk) AS oldest,
        MAX(sent_at) AS last_sent,
        COUNT(*) FILTER (WHERE status = 'FAILED' AND updated_at >= ${hour}
          AND updated_at > COALESCE((SELECT MAX(sent_at) FROM email_messages), '-infinity'))::int AS failed_hour
      FROM email_messages`,
    prisma.$queryRaw<QueueRow[]>`
      SELECT COUNT(*) FILTER (WHERE status = 'PENDING')::int AS waiting,
        MIN(next_attempt_at) FILTER (WHERE status = 'PENDING') AS oldest,
        MAX(last_attempt_at) FILTER (WHERE status = 'SENT') AS last_sent,
        COUNT(*) FILTER (WHERE status = 'FAILED' AND last_attempt_at >= ${hour})::int AS failed_hour
      FROM postback_deliveries`,
    prisma.$queryRaw<QueueRow[]>`
      SELECT COUNT(*) FILTER (WHERE status = 'PENDING')::int AS waiting,
        MIN(next_attempt_at) FILTER (WHERE status = 'PENDING') AS oldest,
        MAX(last_attempt_at) FILTER (WHERE status = 'SENT') AS last_sent,
        COUNT(*) FILTER (WHERE status = 'FAILED' AND last_attempt_at >= ${hour})::int AS failed_hour
      FROM webhook_deliveries`,
    prisma.$queryRaw<QueueRow[]>`
      SELECT COUNT(*) FILTER (WHERE status = 'PENDING')::int AS waiting,
        MIN(next_attempt_at) FILTER (WHERE status = 'PENDING') AS oldest,
        MAX(sent_at) AS last_sent,
        COUNT(*) FILTER (WHERE status = 'FAILED' AND created_at >= ${hour})::int AS failed_hour
      FROM alert_messages`,
    prisma.$queryRaw<QueueRow[]>`
      SELECT COUNT(*) FILTER (WHERE status IN ('QUEUED', 'SENT'))::int AS waiting,
        MIN(COALESCE(next_check_at, created_at)) FILTER (WHERE status IN ('QUEUED', 'SENT')) AS oldest,
        MAX(completed_at) AS last_sent, 0 AS failed_hour
      FROM payout_transfers`,
    prisma.$queryRaw<QueueRow[]>`
      SELECT COUNT(*) FILTER (WHERE status = 'RECEIVED')::int AS waiting,
        MIN(received_at) FILTER (WHERE status = 'RECEIVED') AS oldest,
        MAX(processed_at) AS last_sent, 0 AS failed_hour
      FROM events WHERE status = 'RECEIVED' OR processed_at >= ${new Date(now.getTime() - 60 * 24 * 60 * MIN)}`,
    prisma.$queryRaw<QueueRow[]>`
      SELECT COUNT(*) FILTER (WHERE state IN ('QUEUED', 'SENDING'))::int AS waiting,
        MIN(next_attempt_at) FILTER (WHERE state = 'QUEUED') AS oldest,
        MAX(sent_at) AS last_sent,
        COUNT(*) FILTER (WHERE state IN ('FAILED', 'UNCLEAR') AND updated_at >= ${hour})::int AS failed_hour
      FROM leads WHERE state IN ('QUEUED', 'SENDING', 'FAILED', 'UNCLEAR') OR sent_at >= ${hour}`,
  ]);
  const queue = (
    key: string,
    label: string,
    q: QueueRow,
    word: string,
    url: string,
    job: JobKey,
  ): HealthItem => {
    const base = {
      key: `queue:${key}`,
      group: 'delivery' as const,
      label,
      lastAt: q.last_sent,
      url,
      waiting: q.waiting,
      ...(workerDown && { because: 'service:worker' }),
    };
    if (isOff(job)) return { ...base, status: 'off', summary: 'Turned off in the server settings' };
    if (q.oldest && q.oldest < late)
      return {
        ...base,
        status: 'warn',
        summary: `${plural(q.waiting, word)} waiting; the oldest should have gone ${ago(q.oldest, now)}`,
      };
    const failed = q.failed_hour ? `; ${plural(q.failed_hour, word)} failed in the last hour` : '';
    return {
      ...base,
      status: 'ok',
      summary: `${q.waiting ? `${plural(q.waiting, word)} on the way` : 'Nothing is waiting'}${failed}`,
    };
  };
  const mail = queue('emails', 'Email', email, 'email', '/admin/emails', 'emails');
  const services = await mailServices(prisma, now);
  if (services.allUsedUp && mail.status !== 'off') {
    mail.status = 'warn';
    mail.summary = `Every email service is used up until ${services.allUsedUp.toISOString().slice(0, 16).replace('T', ' ')} UTC; emails wait until then`;
  } else if (
    // With services in Admin → Email services, the server needs no mail settings of its own
    !services.items.length &&
    activeTransport(env as NodeJS.ProcessEnv) === 'log' &&
    mail.status !== 'off'
  ) {
    mail.status = env.NODE_ENV === 'production' ? 'down' : 'off';
    mail.summary = 'No mail server is set, so no email is sent';
  } else if (email.failed_hour >= 3) {
    mail.status = 'down';
    mail.summary = `The last ${email.failed_hour} emails could not be sent`;
  }
  const waitingLong = events.oldest && now.getTime() - events.oldest.getTime() > 24 * 60 * MIN;
  return [
    mail,
    ...services.items,
    queue('postbacks', 'Postbacks to partners', postbacks, 'postback', '/admin/postbacks', 'postbacks'),
    queue('webhooks', 'Outgoing webhooks', webhooks, 'webhook', '/admin/webhooks', 'webhooks'),
    queue('leads', 'Leads to advertisers', leads as QueueRow, 'lead', '/admin/network?tab=leads', 'leads'),
    queue(
      'chat_alerts',
      'Slack and Discord alerts',
      alerts,
      'alert',
      '/admin/integrations?tab=alerts',
      'chat_alerts',
    ),
    queue('payouts', 'Payouts through providers', payouts, 'payout', '/admin/payouts?tab=send', 'payouts'),
    {
      key: 'queue:events',
      group: 'delivery',
      label: 'Sales, sign-ups and refunds received',
      status: waitingLong ? 'warn' : 'ok',
      summary: waitingLong
        ? `${plural(events.waiting, 'record')} waiting for an exchange rate or for the sale it belongs to, since ${ago(events.oldest as Date, now)}`
        : events.waiting
          ? `${plural(events.waiting, 'record')} waiting to be processed`
          : 'Everything received is processed',
      lastAt: events.last_sent,
      url: '/admin/data',
      waiting: events.waiting,
      ...(workerDown && { because: 'service:worker' }),
    },
  ];
}

/** Each enabled email service (Admin → Email services): how much of its allowance is used, and whether it works */
async function mailServices(prisma: PrismaClient, now: Date) {
  const list = await prisma.mailProvider
    .findMany({ where: { enabled: true }, orderBy: [{ brandId: 'asc' }, { position: 'asc' }] })
    .catch(() => []);
  const usage = await providerUsage(
    prisma,
    list.map((p) => p.id),
    now,
  ).catch(() => []);
  const paused = (p: (typeof list)[number]) => !!p.pausedUntil && p.pausedUntil > now;
  const usedUp = (p: (typeof list)[number]) => paused(p) && !!p.pauseReason?.startsWith('Used up');
  const items: HealthItem[] = list.map((p) => {
    const u = usage.find((x) => x.id === p.id);
    const limits = [
      p.dailyLimit != null
        ? `${plural(u?.today ?? 0, 'email')} of ${p.dailyLimit} today`
        : `${plural(u?.today ?? 0, 'email')} today`,
      p.monthlyLimit != null
        ? `${(u?.month ?? 0).toLocaleString('en')} of ${p.monthlyLimit} this month`
        : null,
    ]
      .filter(Boolean)
      .join(', ');
    const base = {
      key: `email:${p.id}`,
      group: 'delivery' as const,
      label: `Email service: ${p.name}`,
      lastAt: p.lastSentAt,
      url: '/admin/email-services',
      brandId: p.brandId,
    };
    if (usedUp(p))
      return {
        ...base,
        status: 'ok' as const,
        quiet: true,
        summary: `${limits}. ${p.pauseReason}; the next service sends`,
      };
    if (paused(p))
      return {
        ...base,
        status: p.pauseReason?.includes('sign-in') ? ('down' as const) : ('warn' as const),
        summary: `${p.pauseReason}: ${p.lastError ?? 'no answer'}. Skipped until ${ago(now, p.pausedUntil as Date).replace(' ago', '')} from now`,
      };
    return { ...base, status: 'ok' as const, summary: limits };
  });
  const firstBack =
    list.every(usedUp) && list.length
      ? new Date(Math.min(...list.map((p) => (p.pausedUntil as Date).getTime())))
      : null;
  return { items, allUsedUp: firstBack };
}

async function dataSources(
  prisma: PrismaClient,
  workerDown: boolean,
  env: Env,
  now: Date,
): Promise<HealthItem[]> {
  const connectors = await prisma.connector.findMany({ orderBy: { createdAt: 'asc' } });
  const out: HealthItem[] = [];
  for (const c of connectors) {
    const adapter = findPlatform(c.platform);
    const base = {
      key: `connector:${c.id}`,
      group: 'data_sources' as const,
      label: c.name,
      brandId: c.brandId,
      url: '/admin/integrations',
    };
    if (c.status === 'PAUSED') {
      out.push({ ...base, status: 'off', summary: 'Paused', lastAt: c.lastSyncAt });
      continue;
    }
    if (!adapter?.createSync) {
      // It sends to us when something happens: there is no "late", only when it last did
      const last = await prisma.platformEvent.findFirst({
        where: { connectorId: c.id },
        orderBy: { receivedAt: 'desc' },
        select: { receivedAt: true },
      });
      out.push({
        ...base,
        status: last ? 'ok' : 'unknown',
        summary: last ? `Last sent something ${ago(last.receivedAt, now)}` : 'Has not sent anything yet',
        lastAt: last?.receivedAt ?? null,
      });
      continue;
    }
    const minutes =
      Number((c.settings as { syncIntervalMinutes?: unknown } | null)?.syncIntervalMinutes) ||
      Number(env.CONNECTOR_SYNC_MINUTES ?? 15) ||
      15;
    const from = c.lastSyncAt ?? c.createdAt;
    const behind = now.getTime() - from.getTime();
    const lateMs = Math.max(3 * minutes, 60) * MIN;
    const why = c.lastError ? `: ${c.lastError}` : '';
    const common = { ...base, lastAt: c.lastSyncAt, ...(workerDown && { because: 'service:worker' }) };
    if (behind > lateMs)
      out.push({
        ...common,
        status: behind > Math.max(6 * 60 * MIN, 2 * lateMs) ? 'down' : 'warn',
        summary: `${c.lastSyncAt ? `Last read ${ago(c.lastSyncAt, now)}` : 'Was never read'}; it should be every ${plural(minutes, 'minute')}${why}`,
      });
    else if (!c.lastSyncAt) out.push({ ...common, status: 'unknown', summary: 'Waiting for its first sync' });
    else
      out.push({
        ...common,
        status: 'ok',
        summary: `${c.status === 'ERROR' ? `The last try failed${why}; trying again. ` : ''}Last read ${ago(c.lastSyncAt, now)}`,
      });
  }
  return out;
}

async function checks(
  prisma: PrismaClient,
  beats: Beat[],
  workerDown: boolean,
  now: Date,
): Promise<HealthItem[]> {
  const out: HealthItem[] = [];
  const brands = await prisma.brand.findMany({ select: { id: true, name: true } });
  const off = beats.some((b) => b.key === 'job:integrity' && flag(b, 'off'));
  for (const b of brands) {
    const last = await prisma.integrityCheck.findFirst({
      where: { brandId: b.id, status: { not: 'RUNNING' } },
      orderBy: { startedAt: 'desc' },
    });
    const base = {
      key: `integrity:${b.id}`,
      group: 'checks' as const,
      label: brands.length > 1 ? `Does the money add up? (${b.name})` : 'Does the money add up?',
      brandId: b.id,
      url: '/admin/system#check',
      lastAt: last?.finishedAt ?? null,
    };
    const old = last && now.getTime() - last.startedAt.getTime() > 30 * 60 * MIN;
    if (last?.status === 'DIFFERENT')
      out.push({
        ...base,
        status: 'down',
        summary: `The check found ${plural(last.differences, 'difference')}`,
      });
    else if (last?.status === 'FAILED')
      out.push({
        ...base,
        status: 'warn',
        summary: `The check could not finish: ${last.error ?? 'unknown error'}`,
      });
    else if (off) out.push({ ...base, status: 'off', summary: 'The nightly check is turned off' });
    else if (!last) out.push({ ...base, status: 'unknown', summary: 'The first check runs tonight' });
    else if (old)
      out.push({
        ...base,
        status: 'warn',
        summary: `Last checked ${ago(last.startedAt, now)}; it should be every night`,
        ...(workerDown && { because: 'service:worker' }),
      });
    else out.push({ ...base, status: 'ok', summary: 'Everything adds up' });
  }
  const [active, failing] = await Promise.all([
    prisma.partnerDomain.count({ where: { status: 'ACTIVE' } }),
    prisma.partnerDomain.count({ where: { status: 'ACTIVE', failingSince: { not: null } } }),
  ]);
  if (active)
    out.push({
      key: 'partner_domains',
      group: 'checks',
      label: 'Partners’ own domains',
      // The partner is told by email after a day
      quiet: true,
      status: failing ? 'warn' : 'ok',
      summary: failing
        ? `${failing} of ${plural(active, 'domain')} ${failing === 1 ? 'does' : 'do'} not work`
        : `${plural(active, 'domain')} in use`,
      lastAt:
        (await prisma.partnerDomain.aggregate({ _max: { lastCheckAt: true } }))._max.lastCheckAt ?? null,
      url: '/admin/links',
    });
  return out;
}

/** The backup service writes this row after each full copy (deploy/backup/backup.sh, step 5.4) */
export const BACKUP_BEAT = 'job:backup';
/** A full copy every night; late after a day and two hours */
const BACKUP_LATE_MS = 26 * 60 * MIN;
/** The change log is copied at least every minute while anything is written (archive_timeout) */
const ARCHIVE_LATE_MS = 15 * MIN;

/**
 * Backups (step 5.4): is the database copying its change log (point-in-time recovery), and when was
 * the last full copy of the database and the files? With DATABASE_BACKUPS=managed the database
 * provider keeps the change log, and only the full copy of the files is watched here.
 */
async function backups(prisma: PrismaClient, beats: Beat[], env: Env, now: Date): Promise<HealthItem[]> {
  const production = env.NODE_ENV === 'production' && !localInstall(env);
  const managed = env.DATABASE_BACKUPS === 'managed';
  // Nothing to do about them in the app: RUNBOOK part 4 says what to do
  const base = { group: 'backups' as const };
  const out: HealthItem[] = [];
  if (!managed) {
    const [a] = await prisma.$queryRaw<
      { mode: string; archived: Date | null; failed: Date | null }[]
    >`SELECT current_setting('archive_mode') AS mode, last_archived_time AS archived,
             last_failed_time AS failed
        FROM pg_stat_archiver`;
    const item = {
      ...base,
      key: 'backup:changes',
      label: 'Backups: the database’s change log',
      lastAt: a?.archived ?? null,
    };
    if (!a || a.mode === 'off')
      out.push({
        ...item,
        status: production ? 'down' : 'off',
        summary: production
          ? 'The database does not copy its change log, so it can only go back to the last full copy (archive_mode is off)'
          : 'Not set up on this server',
      });
    else if (a.failed && (!a.archived || a.failed > a.archived))
      out.push({
        ...item,
        status: 'down',
        summary: `Copying the change log fails since ${ago(a.failed, now)}: the database keeps it meanwhile, and its disk fills`,
      });
    else if (!a.archived)
      out.push({
        ...item,
        status: 'unknown',
        summary: 'Nothing copied yet: the first part goes within a minute of the first change',
      });
    else if (now.getTime() - a.archived.getTime() > ARCHIVE_LATE_MS)
      out.push({
        ...item,
        status: 'warn',
        summary: `Last part copied ${ago(a.archived, now)}; it should be every minute`,
      });
    else out.push({ ...item, status: 'ok', summary: `Copied up to ${ago(a.archived, now)}` });
  }
  const b = beats.find((x) => x.key === BACKUP_BEAT);
  const item = {
    ...base,
    key: 'backup:full',
    label: managed ? 'Backups: the documents and creatives' : 'Backups: the nightly full copy',
    lastAt: b?.lastOkAt ?? null,
  };
  if (!b)
    out.push({
      ...item,
      status: production ? 'down' : 'off',
      summary: production
        ? 'No full copy was ever made: start the backup service'
        : 'Not set up on this server',
    });
  else if (b.failures > 0 && (!b.lastOkAt || (b.lastErrorAt && b.lastErrorAt > b.lastOkAt)))
    out.push({
      ...item,
      status: 'down',
      summary: `The last ${b.failures === 1 ? 'copy' : `${b.failures} copies`} failed: ${b.lastError ?? 'unknown error'}`,
    });
  else if (!b.lastOkAt || now.getTime() - b.lastOkAt.getTime() > BACKUP_LATE_MS)
    out.push({
      ...item,
      status: 'warn',
      summary: b.lastOkAt
        ? `Last full copy ${ago(b.lastOkAt, now)}; it should be every night`
        : 'No full copy finished yet',
    });
  else {
    const info = (b.info ?? {}) as { size?: string; away?: boolean };
    out.push({
      ...item,
      status: info.away === false && production ? 'warn' : 'ok',
      summary:
        info.away === false && production
          ? `Made ${ago(b.lastOkAt, now)}, but only on this server: set BACKUP_COPY_COMMAND`
          : `Made ${ago(b.lastOkAt, now)}${info.size ? ` (${info.size})` : ''}${info.away ? ', and copied away' : ''}`,
    });
  }
  return out;
}

async function database(prisma: PrismaClient, now: Date): Promise<HealthItem> {
  const t0 = performance.now();
  const [r] = await prisma.$queryRaw<{ used: number; max: number; size: string }[]>`
    SELECT (SELECT COUNT(*) FROM pg_stat_activity WHERE datname = current_database())::int AS used,
           current_setting('max_connections')::int AS max,
           pg_size_pretty(pg_database_size(current_database())) AS size`;
  const ms = Math.round(performance.now() - t0);
  const full = r.used / r.max >= 0.8;
  return {
    key: 'database',
    group: 'programs',
    label: 'Database',
    status: full || ms > 5000 ? 'warn' : 'ok',
    summary: full
      ? `${r.used} of ${r.max} connections are used: it may soon refuse new ones`
      : ms > 5000
        ? `Answers slowly (${(ms / 1000).toFixed(1)} seconds)`
        : `Answers in ${ms} ms; ${r.size}`,
    lastAt: now,
  };
}

export interface SystemHealth {
  status: 'ok' | 'warn' | 'down';
  at: Date;
  items: HealthItem[];
}

const BAD = new Set<HealthStatus>(['warn', 'down']);
export const isBad = (i: Pick<HealthItem, 'status'>) => BAD.has(i.status);

export async function systemHealth(
  prisma: PrismaClient,
  opts: { now?: Date; env?: Env } = {},
): Promise<SystemHealth> {
  const now = opts.now ?? new Date();
  const env = opts.env ?? process.env;
  const db = await database(prisma, now);
  const beats = await prisma.systemHeartbeat.findMany();
  const programs = services(beats, now);
  const isDown = (s: ServiceName) => programs.find((p) => p.key === `service:${s}`)?.status === 'down';
  const workerDown = isDown('worker');
  const [delivery, sources, checked] = await Promise.all([
    queues(prisma, beats, workerDown, env, now),
    dataSources(prisma, workerDown, env, now),
    checks(prisma, beats, workerDown, now),
  ]);
  const kept = await backups(prisma, beats, env, now).catch((e): HealthItem[] => [
    {
      key: 'backup:changes',
      group: 'backups',
      label: 'Backups',
      status: 'unknown',
      summary: `Could not be read: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200),
      lastAt: null,
    },
  ]);
  const items = [...programs, db, ...delivery, ...sources, ...checked, ...kept, ...jobs(beats, isDown, now)];
  const status = items.some((i) => i.status === 'down' && !i.because)
    ? 'down'
    : items.some((i) => i.status === 'warn' && !i.because)
      ? 'warn'
      : 'ok';
  return { status, at: now, items };
}
