/**
 * The connector worker. Each tick:
 *   1. marks runs stuck in RUNNING for over an hour as FAILED (the worker died mid-run);
 *   2. queues an incremental sync for every active connector that is due, and a nightly FULL one;
 *   3. runs queued syncs (also those asked for with "Sync now" in the admin);
 *   4. retries events waiting for an exchange rate or their purchase (processPending);
 *   5. optionally fetches the day's ECB exchange rates;
 *   6. settles tiered plans for the periods that have ended and decides loyalty levels (GAM-1),
 *      every few minutes (COM-10), and
 *      moves commissions whose hold period is over from PENDING to READY (@fb/engine, COM-8);
 *   7. closes the monthly and weekly payment cycles that are due (@fb/engine, FIN-2);
 *   8. sends the postbacks that are due, new ones and retries (@fb/ingest, API-3);
 *   9. refreshes the report totals for the days that changed, and once a night rebuilds the
 *      last 35 days in full (@fb/stats, REP-6);
 *  10. sends the system emails that are due, new ones and retries (@fb/mail, COMM-1);
 *  11. once an hour, deletes rate-limit counters older than a day (SEC-6);
 *  12. works out the fraud risk of partners not checked for a day, a batch a tick (FRD-2), and
 *      trains the learned fraud models that are due (BEY-11);
 *  13. works out partners' compliance not checked for a day (documents expire) and emails
 *      partners whose approved documents expire within 30 days, once each (ONB-4, BEY-19);
 *  14. applies trader moves to another partner that were scheduled for a later day (TRK-13);
 *  15. pushes new and changed promo codes to the trading platform (MTR-6);
 *      and, for refer a friend, moves on rewards whose waiting time is over and pushes their codes;
 *  16. converts trades stored before their day's exchange rate was known (MTR-4);
 *  17. emails staff the partner-task reminders that are due, once each (ADM-8), and invited
 *      partners a reminder before their link stops working (6.67);
 *  18. sends the outgoing webhooks and web pushes that are due (API-4, BEY-16);
 *  19. starts the partner news that is due and queues its emails (COMM-2); they go out after the
 *      other emails, at their own pace;
 *  20. sends notifications to partners' Telegram, and staff alerts to Slack and Discord (BEY-16);
 *  21. checks partners' own domains again (BEY-9);
 *  22. once a night, checks that the money and the report totals add up (@fb/ops, BEY-4).
 *
 * Each job stands alone: one that fails is logged and counted, and the others still run. When each
 * last ran, had work or failed is kept for System health (BEY-22).
 *
 * Several workers can run at once: runs are claimed with FOR NO KEY UPDATE SKIP LOCKED, and queueing
 * takes a per-connector advisory lock, so a run is never queued or executed twice.
 * (BullMQ is not needed: the commission engine runs inside event processing.)
 */
import { type PrismaClient, pruneRateLimits, pruneSignInEvents } from '@fb/db';
import {
  closeDueCycles,
  documentsExpiringSoon,
  matureCommissions,
  type ProcessResult as PayoutResult,
  refreshStaleCompliance,
  refreshStalePartnerRisk,
  runCompetitions,
  runIdentityChecks,
  runPayoutTransfers,
  settleBinaryPeriods,
  settleIbDays,
  settleLoyalty,
  settlePlanPeriods,
  settleTierPeriods,
  trainDueModels,
} from '@fb/engine';
import {
  applyDueReassignments,
  convertPendingTrades,
  deliverDueLeads,
  deliverDuePostbacks,
  deliverDueWebhooks,
  eraseDueLeads,
  parseEcbDaily,
  processPending,
  pushFriendCodes,
  pushPromoCodes,
  queueIdentityNotices,
  queueSettledNotice,
  queueSyncRun,
  settleFriendRewards,
  settleQualityHolds,
  storeRates,
} from '@fb/ingest';
import {
  deliverDueAlerts,
  deliverDueEmails,
  deliverDuePushes,
  deliverDueTelegrams,
  notifyStaff,
  queueCompetitionNotice,
  queueEmail,
  queueLoyaltyNotice,
  runBroadcasts,
} from '@fb/mail';
import {
  type JobKey,
  type JobRun,
  jobStarted,
  recheckPartnerDomains,
  recordJobs,
  runDueIntegrityChecks,
} from '@fb/ops';
import { findPlatform } from '@fb/platforms';
import { ITEM_TYPE_LABEL, type ItemType, TAX_FORM_LABEL, type TaxForm } from '@fb/shared/compliance';
import { refreshDailyStats, statsFreshness } from '@fb/stats';
import { logger, measureMs, withSpan } from '@fb/telemetry';
import { remindInvitedPartners } from './invite-reminders';
import { sendStaffDigests } from './staff-digest';
import { executeRun, type SyncOptions } from './sync';

export interface WorkerConfig {
  /** Minutes between incremental syncs, unless the connector's settings.syncIntervalMinutes says otherwise. */
  syncIntervalMinutes: number;
  /** UTC hour of the nightly FULL sync; null = never. */
  fullSyncHourUtc: number | null;
  /** "ecb" fetches the European Central Bank's daily rates; null = rates are entered by staff. */
  fxSource: 'ecb' | null;
  staleRunMinutes: number;
  /** Close payment cycles when due (off in tests, which share the database). */
  paymentCycles: boolean;
  /** Send postbacks: all (true), none (false), or only these affiliates' (tests). */
  postbacks: boolean | { affiliateIds: string[] };
  /**
   * Forward leads to advertisers and erase leads' details past their time (LEAD-2): all (true),
   * none (false or left out), or only these offers' (tests).
   */
  leads?: boolean | { offerIds: string[] };
  /** Only these connectors (tests); default all. */
  connectorIds?: string[];
  /**
   * Report totals: refresh every `minutes`, and rebuild the last `recentDays` days once a night at
   * `rebuildHourUtc` (null = never). false = leave them to the web app's "Refresh now".
   */
  stats: { minutes: number; rebuildHourUtc: number | null; recentDays: number } | false;
  /** Send queued system emails (off in tests, which share the database). */
  emails: boolean;
  /** Delete old rate-limit counters (off in tests). */
  pruneRateLimits?: boolean;
  /**
   * Settle tiered plans for the last two ended periods every `minutes` (settling is idempotent,
   * so several workers may run it). Off when left out (tests, which share the database).
   */
  tiers?: { minutes: number } | false;
  /** Re-score partners whose fraud risk is a day old (off when left out: tests share the database) */
  risk?: boolean;
  /** Train learned fraud models that are due, in the first tick of each hour (off when left out) */
  learned?: boolean;
  /** Re-work out compliance a day old and warn about expiring documents (off when left out) */
  compliance?: boolean;
  /** Apply scheduled trader moves that are due (off when left out: tests share the database) */
  reassignments?: boolean;
  /** Push promo codes to the trading platform (off when left out) */
  promoPush?: boolean;
  /** Refer a friend (RAF): rewards due, codes to the platform; or only these traders' (tests) */
  friends?: boolean | { memberIds: string[] };
  /** Email partner-task reminders that are due (off when left out: tests share the database) */
  taskReminders?: boolean;
  /** Remind invited partners before their link stops working (off when left out: tests share the database) */
  inviteReminders?: boolean;
  /** Staff daily summaries that are due (off when left out: tests share the database) */
  staffDigests?: boolean;
  /** Send outgoing webhooks: all (true), none (false/left out), or only these endpoints' (tests) */
  webhooks?: boolean | { endpointIds: string[] };
  /** Send web pushes for new notifications (off when left out: tests share the database) */
  pushes?: boolean;
  /**
   * Partner news (off when left out: tests share the database): starts what is due, and sends at
   * most this many of its emails a minute, so a mail provider's limits are not used up.
   */
  broadcasts?: { emailsPerMinute: number } | false;
  /** Send notifications to connected Telegram chats (off when left out) */
  telegram?: boolean;
  /** Send staff alerts to Slack and Discord (off when left out) */
  chatAlerts?: boolean;
  /** Check partners' own domains again (off when left out) */
  partnerDomains?: boolean;
  /** The nightly check of the money and the report totals (off when left out) */
  integrity?: { hourUtc: number } | false;
  /** Keep when each job ran, for System health (off when left out: tests share the database) */
  heartbeats?: { everySeconds: number };
  /**
   * Run the long jobs (LONG_JOBS) beside the rounds rather than in them, so emails, payouts and
   * events go on while a year of report totals is rebuilt (step 5.3). A round skips such a job
   * while it is still running. Off when left out: tests wait for every job of a round.
   */
  longJobsApart?: boolean;
}

/** Jobs that can take minutes on a full database: the nightly totals, big competitions */
const LONG_JOBS = new Set<JobKey>(['report_totals', 'competitions']);
/** The long jobs this process is running beside its rounds */
const runningApart = new Map<JobKey, Promise<unknown>>();
/** Runs that could not be written (the database away): written with the next round (step 5.3) */
const unwritten: JobRun[] = [];
/** The long jobs running beside the rounds now */
export const longJobsRunning = (): JobKey[] => [...runningApart.keys()];
/** Resolves once the long jobs running now are done (tests) */
export const longJobsDone = () => Promise.all(runningApart.values());

/** When this process last settled tiers */
let tiersSettledAt = 0;
/** When this process last sent emails of partner news */
let newsSentAt = 0;

export const ECB_DAILY_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';

type Ids = { id: string }[];

/** From here on a job is shown as running */
const SLOW_JOB_MS = 60_000;

export async function tick(prisma: PrismaClient, config: WorkerConfig, opts: SyncOptions = {}) {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? logger('worker');
  const at = now();
  const runs: JobRun[] = [];
  let recorded = 0;
  const record = async () => {
    const rest = [...unwritten.splice(0), ...runs.slice(recorded)];
    recorded = runs.length;
    // A job left shown as running would look stuck until its next run
    if (config.heartbeats && !(await recordJobs(prisma, rest, config.heartbeats.everySeconds)))
      unwritten.push(...rest.slice(-200));
  };

  /** Runs one job on its own: a failure is logged and counted, and the next job still runs. */
  async function job<T>(
    key: JobKey,
    on: unknown,
    otherwise: T,
    run: () => Promise<T>,
    worked: (r: T) => unknown = (r) => r,
    everySeconds?: number,
  ): Promise<T> {
    if (!on) {
      runs.push({ job: key, off: true });
      return otherwise;
    }
    if (config.longJobsApart && LONG_JOBS.has(key)) {
      // Still running from an earlier round: it is shown as running, nothing to start
      if (runningApart.has(key)) return otherwise;
      const apart = timedJob(key, otherwise, run, worked, everySeconds)
        .then(() => record())
        .catch((e) => log.warn(`${key}: ${e instanceof Error ? e.message : e}`))
        .finally(() => runningApart.delete(key));
      runningApart.set(key, apart);
      return otherwise;
    }
    return timedJob(key, otherwise, run, worked, everySeconds);
  }

  async function timedJob<T>(
    key: JobKey,
    otherwise: T,
    run: () => Promise<T>,
    worked: (r: T) => unknown,
    everySeconds: number | undefined,
  ): Promise<T> {
    const startedAt = new Date();
    // A round is written at its end; a job that takes long is shown as running meanwhile
    let shown: Promise<unknown> | undefined;
    const slow = config.heartbeats
      ? setTimeout(() => {
          shown = record().then(() => jobStarted(prisma, key, startedAt));
        }, SLOW_JOB_MS)
      : undefined;
    const t0 = performance.now();
    let error: string | null = null;
    let result = otherwise;
    try {
      result = await withSpan(`job ${key}`, { 'job.name': key }, run);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      log.warn(`${key}: ${error}`);
    }
    const ms = performance.now() - t0;
    clearTimeout(slow);
    await shown;
    measureMs('job.duration', ms, { 'job.name': key, 'job.ok': !error });
    runs.push({ job: key, startedAt, ms, error, worked: !error && !!worked(result), everySeconds });
    return result;
  }

  // 1. Stale runs, 2. queue the syncs that are due, 3. run them
  const synced = await job(
    'sync',
    true,
    { stale: 0, queued: 0, ran: 0 },
    () => runSyncs(prisma, config, opts, at, now),
    (r) => r.queued + r.ran,
  );

  // 4. Events waiting for a rate or their purchase
  const pending = await job(
    'pending_events',
    true,
    { processed: 0, waiting: 0, failed: 0 },
    () => processPending(prisma, { now: now() }),
    (r) => r.processed + r.failed,
  );

  // Sales held by customer quality rules whose window is over: released, to review or rejected (DRM-1)
  const quality = await job(
    'quality_holds',
    true,
    0,
    async () => (await settleQualityHolds(prisma, { now: now() })).length,
  );

  // Payouts through providers (FIN-9): send queued transfers, ask how sent ones are going
  const payouts = await job(
    'payouts',
    true,
    { processed: 0, paid: 0, failed: 0 },
    () => runPayouts(prisma, now(), opts.fetch, log),
    (r) => r.processed,
  );

  // Identity checks (ONB-5): ask the provider about checks a webhook has not settled
  const identity = await job(
    'identity',
    true,
    { checked: 0, changed: 0, failed: 0 },
    () => runIdentity(prisma, now(), opts.fetch, log),
    (r) => r.checked,
  );

  // 5. Exchange rates
  const rates = await job('exchange_rates', config.fxSource === 'ecb', 0, () =>
    fetchEcbRates(prisma, at, opts),
  );

  // 6. Tier adjustments for periods that have ended, then commissions out of their hold period
  let tiers = 0;
  let periods = 0;
  if (!config.tiers) runs.push({ job: 'settlements', off: true });
  else if (at.getTime() - tiersSettledAt >= config.tiers.minutes * 60_000) {
    tiersSettledAt = at.getTime();
    await job(
      'settlements',
      true,
      null,
      async () => {
        const problems: string[] = [];
        /** One kind of settlement that fails does not stop the others */
        const part = async <T>(what: string, run: () => Promise<T>): Promise<T | null> =>
          run().catch((e) => {
            problems.push(`${what}: ${e instanceof Error ? e.message : e}`);
            return null;
          });
        const some = (rows: { deltaCents: number }[] | null | undefined) =>
          (rows ?? []).filter((r) => r.deltaCents !== 0).length;
        tiers = ((await part('tiers', () => settleTierPeriods(prisma, { now: now() }))) ?? []).filter(
          (t) => t.adjustmentCents !== 0,
        ).length;
        // CPC days, formula periods and high-water marks (COM-14, COM-19, COM-20), on the same timer
        const settled = await part('plan periods', () => settlePlanPeriods(prisma, { now: now() }));
        periods = some(settled?.clicks) + some(settled?.formulas) + some(settled?.highWater);
        // IB commissions on the last ended days' closed trades (IB-7), on the same timer
        periods += some(await part('IB', () => settleIbDays(prisma, { now: now() })));
        periods += some(await part('binary', () => settleBinaryPeriods(prisma, { now: now() })));
        // Loyalty levels last (GAM-1): the periods' results are settled, and a new level is told
        const levels = await part('loyalty', () =>
          settleLoyalty(prisma, { now: now(), notify: queueLoyaltyNotice }),
        );
        periods += (levels?.placed ?? 0) + (levels?.decided ?? 0) + (levels?.bonuses ?? 0);
        if (problems.length) throw new Error(problems.join('; '));
        return null;
      },
      () => tiers + periods,
      config.tiers.minutes * 60,
    );
  }

  // Competitions (GAM-2): live standings, what is over, the next rounds; on the settlements' timer
  let standings = 0;
  if (!config.tiers) runs.push({ job: 'competitions', off: true });
  else if (tiersSettledAt === at.getTime())
    await job(
      'competitions',
      true,
      null,
      async () => {
        const r = await runCompetitions(prisma, { now: now(), notify: queueCompetitionNotice });
        standings = r.refreshed + r.announced + r.ended + r.rounds;
        return null;
      },
      () => standings,
      config.tiers.minutes * 60,
    );
  const matured = await job('mature', true, 0, () => matureCommissions(prisma, { now: now() }));

  // 7. Payment cycles that are due (a cycle label is unique, so this runs once per period)
  const cycles = await job(
    'payment_cycles',
    config.paymentCycles,
    0,
    async () => (await closeDueCycles(prisma, { now: now() })).length,
  );

  // 8. Postbacks due (claimed with SKIP LOCKED, so workers never send one twice)
  const postbacks = await job(
    'postbacks',
    config.postbacks,
    { sent: 0, retrying: 0, failed: 0, skipped: 0 },
    () =>
      deliverDuePostbacks(prisma, {
        now: now(),
        ...(typeof config.postbacks === 'object' && { affiliateIds: config.postbacks.affiliateIds }),
      }),
    (r) => r.sent + r.retrying + r.failed,
  );

  // 8b. Leads due to be forwarded (claimed with SKIP LOCKED, so no lead is sent twice), and the
  // details of leads past the brand's set time erased
  const leads = await job(
    'leads',
    config.leads ?? false,
    {
      sent: 0,
      rejected: 0,
      retrying: 0,
      failed: 0,
      unclear: 0,
      recovered: 0,
      movedOn: 0,
      waiting: 0,
      unplaced: 0,
      erased: 0,
    },
    async () => {
      const only = typeof config.leads === 'object' ? config.leads.offerIds : undefined;
      const r = await deliverDueLeads(prisma, { now: now(), ...(only && { offerIds: only }) });
      return { ...r, erased: only ? 0 : await eraseDueLeads(prisma, now()) };
    },
    (r) =>
      r.sent +
      r.rejected +
      r.retrying +
      r.failed +
      r.unclear +
      r.recovered +
      r.movedOn +
      r.waiting +
      r.unplaced +
      r.erased,
  );

  // The nightly check, before the night's rebuild of the report totals, which would hide a wrong one
  const integrity = await job(
    'integrity',
    config.integrity,
    [],
    () =>
      runDueIntegrityChecks(prisma, {
        hourUtc: (config.integrity as { hourUtc: number }).hourUtc,
        now: now(),
      }),
    (r) => r.length,
  );

  // 9. Report totals (a refresh already running elsewhere is skipped, not waited for)
  let stats: { days: number; full: boolean } | null = null;
  if (!config.stats) runs.push({ job: 'report_totals', off: true });
  else {
    const { minutes, rebuildHourUtc, recentDays } = config.stats;
    const fresh = await statsFreshness(prisma);
    const startOfDay = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
    const nightly =
      rebuildHourUtc != null &&
      at.getUTCHours() >= rebuildHourUtc &&
      (!fresh.lastFullAt || fresh.lastFullAt < startOfDay);
    const due = !fresh.lastRunAt || at.getTime() - fresh.lastRunAt.getTime() >= minutes * 60_000;
    if (nightly || due)
      stats = await job(
        'report_totals',
        true,
        null as { days: number; full: boolean } | null,
        async () => {
          const r = await refreshDailyStats(prisma, {
            now: now(),
            wait: false,
            ...(nightly && { recentDays }),
          });
          return r.skipped ? null : { days: r.days, full: r.full || nightly };
        },
        (r) => r?.days,
        minutes * 60,
      );
  }

  // 10. System emails due (claimed with SKIP LOCKED, so workers never send one twice)
  const emails = { sent: 0, retrying: 0, failed: 0 };
  const sendEmails = async (o: { bulk: boolean; limit?: number; concurrency?: number }) => {
    for (const r of await deliverDueEmails(prisma, { now: now(), ...o }))
      emails[r.status === 'SENT' ? 'sent' : r.status === 'QUEUED' ? 'retrying' : 'failed']++;
  };
  await job(
    'emails',
    config.emails,
    undefined,
    () => sendEmails({ bulk: false }),
    () => emails.sent + emails.retrying + emails.failed,
  );

  // Partner news: start what is due, then its emails at their own pace, after all others
  const news = await job(
    'broadcasts',
    config.broadcasts,
    { started: 0, queued: 0, finished: 0, failed: 0 },
    async () => {
      const { emailsPerMinute } = config.broadcasts as { emailsPerMinute: number };
      const r = await runBroadcasts(prisma, { now: now() });
      if (config.emails) {
        const minutes = newsSentAt ? Math.min(1, (at.getTime() - newsSentAt) / 60_000) : 1;
        const limit = Math.floor(emailsPerMinute * minutes);
        if (limit > 0) {
          newsSentAt = at.getTime();
          await sendEmails({ bulk: true, limit, concurrency: 5 });
        }
      }
      return r;
    },
    (r) => r.started + r.queued + r.finished,
  );

  // 11. Old rate-limit counters, in the first tick of each hour, and the public API's usage log
  // after 90 days and old sign-in record lines (6.71), once a day
  const pruned = await job('cleanup', config.pruneRateLimits, 0, async () => {
    if (at.getUTCMinutes() !== 0) return 0;
    if (at.getUTCHours() === 3) {
      await pruneApiUsage(prisma, at);
      await pruneSignInEvents(prisma, at);
    }
    return pruneRateLimits(prisma, at);
  });

  // 12. Partners' fraud risk, re-worked out once a day (refunds and payout details change)
  const risk = await job('risk', config.risk, 0, () => refreshStalePartnerRisk(prisma, { now: now() }));

  // 12a. Learned fraud models (BEY-11) that are due, checked in the first tick of each hour
  const learned = await job('learned', config.learned, 0, () =>
    at.getUTCMinutes() === 0 ? trainDueModels(prisma, { now: now() }) : Promise.resolve(0),
  );

  // 13. Compliance a day old, and documents about to expire
  const compliance = await job(
    'compliance',
    config.compliance,
    { refreshed: 0, warned: 0 },
    async () => ({
      refreshed: await refreshStaleCompliance(prisma, { now: now() }),
      warned: await warnExpiringDocuments(prisma, now()),
    }),
    (r) => r.refreshed + r.warned,
  );

  // 14. Trader moves scheduled for today or earlier
  const reassigned = await job(
    'reassignments',
    config.reassignments,
    { applied: 0, failed: 0 },
    () => applyDueReassignments(prisma, { now: now() }),
    (r) => r.applied + r.failed,
  );

  // 15. Promo codes to the platform
  const promo = await job(
    'promo_push',
    config.promoPush,
    { pushed: 0, failed: 0, skipped: 0 },
    () =>
      pushPromoCodes(prisma, {
        now: now(),
        fetch: opts.fetch,
        ...(config.connectorIds && { connectorIds: config.connectorIds }),
      }),
    (r) => r.pushed + r.failed,
  );

  // Refer a friend (RAF): rewards whose waiting time is over, then the codes they give
  const friends = await job(
    'friend_rewards',
    config.friends,
    { due: 0, given: 0, pushed: 0, failed: 0 },
    async () => {
      const only = typeof config.friends === 'object' ? config.friends : {};
      const settled = await settleFriendRewards(prisma, { now: now(), ...only });
      const codes = await pushFriendCodes(prisma, {
        now: now(),
        fetch: opts.fetch,
        ...only,
        ...(config.connectorIds && { connectorIds: config.connectorIds }),
      });
      return { ...settled, pushed: codes.pushed, failed: codes.failed };
    },
    (r) => r.due + r.given + r.pushed + r.failed,
  );

  // 16. Trades waiting for their day's rate
  const tradesConverted = await job('trades', true, 0, () => convertPendingTrades(prisma));

  // 17. Task reminders due
  const reminders = await job('task_reminders', config.taskReminders, 0, () =>
    sendTaskReminders(prisma, now()),
  );

  // 17a. Invited partners whose link stops working soon (step 6.67)
  const inviteReminders = await job('invite_reminders', config.inviteReminders, 0, () =>
    remindInvitedPartners(prisma, now()),
  );

  // 17b. Staff daily summaries at the hour each chose (step 6.69)
  const staffDigests = await job('staff_digests', config.staffDigests, 0, () =>
    sendStaffDigests(prisma, now()),
  );

  // 18. Outgoing webhooks due (claimed with SKIP LOCKED)
  const webhooks = await job(
    'webhooks',
    config.webhooks,
    { sent: 0, retrying: 0, failed: 0, skipped: 0 },
    () =>
      deliverDueWebhooks(prisma, {
        now: now(),
        ...(typeof config.webhooks === 'object' && { endpointIds: config.webhooks.endpointIds }),
      }),
    (r) => r.sent + r.retrying + r.failed,
  );

  // 19. Web pushes for new notifications (no data: the device fetches the newest from the app)
  const pushes = await job(
    'pushes',
    config.pushes,
    { people: 0, sent: 0, failed: 0, removed: 0 },
    () => deliverDuePushes(prisma, { now: now(), fetch: opts.fetch }),
    (r) => r.people,
  );

  // 20. Telegram for partners, Slack and Discord for staff
  const telegram = await job(
    'telegram',
    config.telegram,
    { people: 0, sent: 0, failed: 0, removed: 0 },
    () => deliverDueTelegrams(prisma, { now: now(), fetch: opts.fetch }),
    (r) => r.people,
  );
  const alerts = await job(
    'chat_alerts',
    config.chatAlerts,
    { sent: 0, retrying: 0, failed: 0, skipped: 0 },
    () => deliverDueAlerts(prisma, { now: now(), fetch: opts.fetch }),
    (r) => r.sent + r.retrying + r.failed,
  );

  // 21. Partners' own domains
  const domains = await job(
    'partner_domains',
    config.partnerDomains,
    { checked: 0, activated: 0, failing: 0 },
    () => recheckPartnerDomains(prisma, { now: now() }),
    (r) => r.checked,
  );

  await record();

  return {
    staleRuns: synced.stale,
    queued: synced.queued,
    ran: synced.ran,
    pending,
    quality,
    payouts,
    identity,
    rates,
    matured,
    tiers,
    periods,
    cycles,
    postbacks,
    leads,
    stats,
    emails,
    pruned,
    risk,
    learned,
    compliance,
    reassigned,
    promo,
    friends,
    tradesConverted,
    reminders,
    inviteReminders,
    staffDigests,
    webhooks,
    pushes,
    news,
    telegram,
    alerts,
    domains,
    integrity: integrity.map((r) => r.status),
    /** Jobs that failed in this round */
    failed: runs.filter((r) => r.error).map((r) => r.job),
  };
}

/** Marks runs that died, queues the syncs that are due and runs them, one at a time. */
async function runSyncs(
  prisma: PrismaClient,
  config: WorkerConfig,
  opts: SyncOptions,
  at: Date,
  now: () => Date,
): Promise<{ stale: number; queued: number; ran: number }> {
  // 1. Stale runs
  const stale = await prisma.syncRun.updateMany({
    where: {
      status: 'RUNNING',
      startedAt: { lt: new Date(at.getTime() - config.staleRunMinutes * 60_000) },
      ...(config.connectorIds && { connectorId: { in: config.connectorIds } }),
    },
    data: {
      status: 'FAILED',
      finishedAt: at,
      errors: [{ record: 'run', message: 'stopped (worker restarted?)' }],
    },
  });

  // 2. Queue due syncs
  const connectors = await prisma.connector.findMany({
    where: {
      status: { in: ['ACTIVE', 'ERROR'] },
      ...(config.connectorIds && { id: { in: config.connectorIds } }),
    },
    select: { id: true, platform: true, lastSyncAt: true, settings: true },
  });
  let queued = 0;
  for (const c of connectors) {
    if (!findPlatform(c.platform)?.createSync) continue;
    const minutes =
      Number((c.settings as { syncIntervalMinutes?: unknown } | null)?.syncIntervalMinutes) ||
      config.syncIntervalMinutes;
    const due = !c.lastSyncAt || at.getTime() - c.lastSyncAt.getTime() >= minutes * 60_000;
    const startOfDay = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
    const fullDue =
      config.fullSyncHourUtc != null &&
      at.getUTCHours() === config.fullSyncHourUtc &&
      !(await prisma.syncRun.count({
        where: { connectorId: c.id, kind: 'FULL', startedAt: { gte: startOfDay } },
      }));
    if (!due && !fullDue) continue;
    if (await queueSyncRun(prisma, c.id, fullDue ? 'FULL' : 'INCREMENTAL', 'schedule')) queued++;
  }

  // 3. Run queued syncs, one at a time
  let ran = 0;
  for (;;) {
    const only = config.connectorIds ?? null;
    const [claimed] = await prisma.$queryRaw<Ids>`
      UPDATE sync_runs SET status = 'RUNNING', started_at = ${now()}
      WHERE id = (
        SELECT id FROM sync_runs
        WHERE status = 'QUEUED' AND (${only}::text[] IS NULL OR connector_id = ANY(${only}::text[]))
        ORDER BY started_at FOR NO KEY UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id`;
    if (!claimed) break;
    await executeRun(prisma, claimed.id, opts);
    ran++;
  }
  return { stale: stale.count, queued, ran };
}

/**
 * One email per open task whose reminder time has come, to the person it is assigned to (or who
 * made it). Each is claimed first, so two workers never send the same reminder. Changing the
 * reminder time on the task clears remindedAt, so a new time sends again.
 */
export async function sendTaskReminders(prisma: PrismaClient, at: Date): Promise<number> {
  const due = await prisma.partnerTask.findMany({
    where: { status: 'OPEN', remindedAt: null, remindAt: { lte: at } },
    orderBy: { remindAt: 'asc' },
    take: 100,
    select: {
      id: true,
      title: true,
      dueAt: true,
      remindAt: true,
      affiliateId: true,
      affiliate: { select: { referralCode: true, user: { select: { name: true } } } },
      assignee: { select: { id: true, name: true, email: true, status: true } },
      createdBy: { select: { id: true, name: true, email: true, status: true } },
    },
  });
  let sent = 0;
  for (const t of due) {
    const claimed = await prisma.partnerTask.updateMany({
      where: { id: t.id, remindedAt: null },
      data: { remindedAt: at },
    });
    if (!claimed.count) continue;
    const to = t.assignee ?? t.createdBy;
    if (!to || to.status !== 'ACTIVE') continue;
    await queueEmail(prisma, {
      kind: 'task_reminder',
      to: to.email,
      // Not linked to the partner: it is staff mail, not part of the partner's email history
      userId: to.id,
      data: {
        name: to.name,
        title: t.title,
        partner: `${t.affiliate.user.name} (${t.affiliate.referralCode})`,
        dueAt: t.dueAt?.toISOString() ?? null,
        affiliateId: t.affiliateId,
      },
      dedupeKey: `task_reminder:${t.id}:${t.remindAt?.toISOString() ?? ''}`,
      now: at,
    });
    sent++;
  }
  return sent;
}

/** One email per approved document that expires within 30 days (ONB-4). */
async function warnExpiringDocuments(prisma: PrismaClient, at: Date): Promise<number> {
  let n = 0;
  for (const d of await documentsExpiringSoon(prisma, { now: at })) {
    const label =
      d.requirement?.label ??
      (d.taxForm ? TAX_FORM_LABEL[d.taxForm as TaxForm] : ITEM_TYPE_LABEL[d.type as ItemType]);
    await queueEmail(prisma, {
      kind: 'document_expiring',
      to: d.affiliate.user.email,
      userId: d.affiliate.userId,
      affiliateId: d.affiliateId,
      data: { name: d.affiliate.user.name, document: label, expiresAt: d.expiresAt?.toISOString() },
      dedupeKey: `document_expiring:${d.id}`,
      now: at,
    });
    await prisma.complianceDocument.update({ where: { id: d.id }, data: { expiryWarnedAt: at } });
    n++;
  }
  return n;
}

/** Once a day after the ECB publishes (around 16:00 CET), unless today's rates are already in. */
async function fetchEcbRates(prisma: PrismaClient, at: Date, opts: SyncOptions): Promise<number> {
  const latest = await prisma.fxRate.findFirst({ where: { source: 'ecb' }, orderBy: { rateDate: 'desc' } });
  const today = at.toISOString().slice(0, 10);
  if (latest && latest.rateDate.toISOString().slice(0, 10) >= today) return 0;
  if (latest && at.getTime() - latest.createdAt.getTime() < 6 * 3600_000) return 0;
  const res = await (opts.fetch ?? fetch)(ECB_DAILY_URL, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return storeRates(prisma, parseEcbDaily(await res.text()), 'ecb');
}

/** How long calls to the public API stay in the usage log */
const API_USAGE_DAYS = 90;
export const pruneApiUsage = (prisma: PrismaClient, at: Date) =>
  prisma.apiUsageLog.deleteMany({
    where: { createdAt: { lt: new Date(at.getTime() - API_USAGE_DAYS * 86_400_000) } },
  });

const PAYOUT_PROBLEM: Partial<Record<PayoutResult['outcome'], string>> = {
  refused: 'refused a payout',
  failed: 'could not deliver a payout',
  needs_staff: 'payout needs checking',
};

/**
 * Sends queued payout transfers and checks sent ones (FIN-9). A payment the provider settled
 * gets its partner notice; a refused, failed or unclear transfer tells the staff who send payouts.
 */
async function runPayouts(
  prisma: PrismaClient,
  at: Date,
  fetchImpl: typeof fetch | undefined,
  log: Pick<Console, 'warn'>,
): Promise<{ processed: number; paid: number; failed: number }> {
  const results = await runPayoutTransfers(prisma, { now: at, fetch: fetchImpl });
  for (const r of results) {
    if (r.paymentSettled)
      await queueSettledNotice(prisma, r.paymentId).catch((e) =>
        log.warn(`payment notice: ${e instanceof Error ? e.message : e}`),
      );
    const problem = PAYOUT_PROBLEM[r.outcome];
    if (problem)
      await notifyStaff(prisma, {
        permission: 'payouts.execute',
        affiliateId: r.affiliateId,
        category: 'payouts',
        kind: 'staff.payout_problem',
        title: `${PROVIDER_NAME[r.provider] ?? r.provider} ${problem}`,
        body: r.message?.slice(0, 300) ?? null,
        url: '/admin/payouts?tab=send',
        dedupeKey: `payout:${r.transferId}:${r.outcome}`,
        now: at,
      }).catch((e) => log.warn(`payout notice: ${e instanceof Error ? e.message : e}`));
  }
  return {
    processed: results.length,
    paid: results.filter((r) => r.outcome === 'paid').length,
    failed: results.filter((r) => r.outcome === 'failed' || r.outcome === 'refused').length,
  };
}

/**
 * Asks the identity provider about links not used yet and checks under review (ONB-5), in case a
 * webhook was lost; a result that changed tells the partner (and staff when needed). The emails
 * are sent with the rest of the outbox later in this tick.
 */
async function runIdentity(
  prisma: PrismaClient,
  at: Date,
  fetchImpl: typeof fetch | undefined,
  log: Pick<Console, 'warn'>,
): Promise<{ checked: number; changed: number; failed: number }> {
  const r = await runIdentityChecks(prisma, { now: at, fetch: fetchImpl });
  for (const e of r.errors) log.warn(`identity ${e}`);
  for (const x of r.results)
    await queueIdentityNotices(prisma, x).catch((e) =>
      log.warn(`identity notice: ${e instanceof Error ? e.message : e}`),
    );
  return { checked: r.results.length, changed: r.results.filter((x) => x.changed).length, failed: r.failed };
}

const PROVIDER_NAME: Record<string, string> = { paypal: 'PayPal', wise: 'Wise', nowpayments: 'NOWPayments' };
