/**
 * Heartbeats (BEY-22): every program writes "I am here" twice a minute, and the worker writes when
 * each of its jobs last ran, last had something to do and last failed. System health reads them.
 */
import { hostname } from 'node:os';
import { logger } from '@fb/telemetry/log';
import { Prisma, type PrismaClient } from './generated/prisma/client';

const log = logger('heartbeat');

export const SERVICES = { web: 'Web app', tracker: 'Tracker', api: 'Events API', worker: 'Worker' } as const;
export type ServiceName = keyof typeof SERVICES;
export const BEAT_SECONDS = 30;

/** Stays the same when a program restarts on the same server; set INSTANCE_ID to choose it. */
export const instanceId = (env: Record<string, string | undefined> = process.env) =>
  (env.INSTANCE_ID?.trim() || hostname() || 'server').slice(0, 90);

/** The commit the program's image was built from (CI passes GIT_SHA as APP_VERSION); null locally */
export const appVersion = (env: Record<string, string | undefined> = process.env) =>
  env.APP_VERSION?.trim().slice(0, 64) || null;

export async function beat(
  prisma: PrismaClient,
  name: ServiceName,
  opts: { instance?: string; startedAt: Date; now?: Date; stopped?: boolean; version?: string | null },
) {
  const instance = opts.instance ?? instanceId();
  const key = `service:${name}:${instance}`.slice(0, 160);
  const version = opts.version === undefined ? appVersion() : opts.version;
  const data = {
    startedAt: opts.startedAt,
    lastAt: opts.now ?? new Date(),
    everySeconds: BEAT_SECONDS,
    // Each program says which version it runs (6.69), so System health shows all of them
    info: { ...(opts.stopped ? { stopped: true } : {}), ...(version ? { version } : {}) },
  };
  await prisma.systemHeartbeat.upsert({
    where: { key },
    create: { key, kind: 'SERVICE', name, instance, ...data },
    update: data,
  });
}

/** Beats now and every 30 seconds; stop() says the program was stopped on purpose. */
export function startHeartbeat(
  prisma: PrismaClient,
  name: ServiceName,
  opts: { instance?: string; everyMs?: number } = {},
): { startedAt: Date; stop: () => Promise<void> } {
  const startedAt = new Date();
  let failing = false;
  // Servers that are long gone
  void prisma.systemHeartbeat
    .deleteMany({
      where: { kind: 'SERVICE', name, lastAt: { lt: new Date(startedAt.getTime() - 30 * 86_400_000) } },
    })
    .catch(() => {});
  const once = (stopped = false) =>
    beat(prisma, name, { instance: opts.instance, startedAt, stopped }).then(
      () => {
        failing = false;
      },
      (e) => {
        // Said once, not twice a minute, while the database is away
        if (!failing) log.warn('could not be written', e);
        failing = true;
      },
    );
  void once();
  const timer = setInterval(() => void once(), opts.everyMs ?? BEAT_SECONDS * 1000);
  timer.unref?.();
  return {
    startedAt,
    stop: async () => {
      clearInterval(timer);
      await once(true);
    },
  };
}

/** The background jobs. Their keys are kept in the heartbeats. */
export const JOBS = {
  sync: 'Read new data from the trading platform',
  pending_events: 'Retry sales and refunds that were waiting',
  quality_holds: 'Release or reject sales held by the quality rules',
  settlements: 'Settle tiers, formulas, IB commissions and loyalty levels',
  competitions: 'Competitions: standings, endings and next rounds',
  mature: 'Release commissions after their hold period',
  payment_cycles: 'Close payment cycles',
  payouts: 'Send payouts and check on them',
  report_totals: 'Update the report totals',
  integrity: 'Check that the money adds up (nightly)',
  emails: 'Send emails',
  broadcasts: 'Send partner news',
  postbacks: 'Send postbacks to partners',
  leads: 'Forward leads to advertisers and erase old leads’ details',
  webhooks: 'Send outgoing webhooks',
  pushes: 'Send push notifications',
  telegram: 'Send Telegram messages',
  chat_alerts: 'Send alerts to Slack and Discord',
  identity: 'Check identity verifications',
  risk: 'Work out partners’ fraud risk',
  learned: 'Train the learned fraud score when it is due',
  compliance: 'Check partners’ documents',
  reassignments: 'Move traders on their planned day',
  promo_push: 'Send promo codes to the platform',
  friend_rewards: 'Refer a friend: rewards due and their codes',
  trades: 'Convert trades waiting for a rate',
  task_reminders: 'Send task reminders',
  invite_reminders: 'Remind invited partners before their link stops working',
  staff_digests: 'Email staff their daily summary',
  exchange_rates: 'Fetch exchange rates',
  partner_domains: 'Check partners’ own domains',
  cleanup: 'Delete old counters and logs',
  scheduled_reports: 'Build and email scheduled reports',
} as const;
export type JobKey = keyof typeof JOBS;

export interface JobRun {
  job: JobKey;
  /** Turned off in the settings */
  off?: boolean;
  startedAt?: Date;
  ms?: number;
  error?: string | null;
  /** It had something to do */
  worked?: boolean;
  /** When it does not run in every round */
  everySeconds?: number;
}

/**
 * Writes what a round of jobs did. Never throws: monitoring must not stop the work. False when it
 * could not be written (the database away): the caller keeps the runs for its next try. Of one
 * job's runs only the last is written.
 */
export async function recordJobs(
  prisma: PrismaClient,
  runs: JobRun[],
  everySeconds: number,
  now = new Date(),
): Promise<boolean> {
  if (!runs.length) return true;
  const last = [...new Map(runs.map((r) => [r.job, r])).values()];
  const rows = last.map((r) => {
    const ok = !r.off && !r.error;
    return Prisma.sql`(${`job:${r.job}`}, 'JOB'::"HeartbeatKind", ${r.job}, ${r.startedAt ?? now}::timestamp,
      ${now}::timestamp, ${ok ? now : null}::timestamp, ${ok && r.worked ? now : null}::timestamp,
      ${r.error ? now : null}::timestamp, ${r.error?.slice(0, 500) ?? null}::text, ${r.error ? 1 : 0}::int,
      ${r.ms == null ? null : Math.round(r.ms)}::int, ${r.everySeconds ?? everySeconds}::int,
      ${JSON.stringify(r.off ? { off: true } : {})}::jsonb)`;
  });
  return prisma.$executeRaw`
    INSERT INTO system_heartbeats AS h (key, kind, name, started_at, last_at, last_ok_at, last_work_at,
      last_error_at, last_error, failures, duration_ms, every_seconds, info)
    VALUES ${Prisma.join(rows)}
    ON CONFLICT (key) DO UPDATE SET
      started_at = EXCLUDED.started_at,
      last_at = EXCLUDED.last_at,
      last_ok_at = COALESCE(EXCLUDED.last_ok_at, h.last_ok_at),
      last_work_at = COALESCE(EXCLUDED.last_work_at, h.last_work_at),
      last_error_at = COALESCE(EXCLUDED.last_error_at, h.last_error_at),
      last_error = COALESCE(EXCLUDED.last_error, h.last_error),
      failures = CASE WHEN EXCLUDED.failures > 0 THEN h.failures + 1 ELSE 0 END,
      duration_ms = EXCLUDED.duration_ms,
      every_seconds = EXCLUDED.every_seconds,
      info = EXCLUDED.info`.then(
    () => true,
    (e) => {
      log.warn('jobs could not be written', e);
      return false;
    },
  );
}

/** Says that a job started, so a long or stuck one is seen as running and not as missing. */
export async function jobStarted(prisma: PrismaClient, job: JobKey, now = new Date()): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO system_heartbeats (key, kind, name, started_at, last_at, info)
    VALUES (${`job:${job}`}, 'JOB'::"HeartbeatKind", ${job}, ${now}::timestamp, ${now}::timestamp, '{"running": true}')
    ON CONFLICT (key) DO UPDATE SET started_at = EXCLUDED.started_at, info = EXCLUDED.info`.catch(() => {});
}
