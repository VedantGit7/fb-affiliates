/** Runs the connector worker: a tick every CONNECTOR_TICK_SECONDS (default 30). */
import { createPrismaClient } from '@fb/db';
import { startHeartbeat, startWatch } from '@fb/ops';
import { refuseUnsafeSettings } from '@fb/shared/start-settings';
import { logger, setLogService, startTelemetry } from '@fb/telemetry';
import { tick, type WorkerConfig } from './worker';

setLogService('worker');
const log = logger('worker');
// Unsafe or missing settings stop it before anything else (step 5.4)
refuseUnsafeSettings('worker', { log: (line) => log.error(line) });

if (!process.env.DATA_ENCRYPTION_KEYS) throw new Error('DATA_ENCRYPTION_KEYS is not set (see .env.example)');
const env = process.env;
const hour = env.CONNECTOR_FULL_SYNC_HOUR_UTC;
const tickMs = Number(env.CONNECTOR_TICK_SECONDS ?? 30) * 1000;
const config: WorkerConfig = {
  syncIntervalMinutes: Number(env.CONNECTOR_SYNC_MINUTES ?? 15),
  fullSyncHourUtc: hour === '' || hour === 'off' ? null : Number(hour ?? 3),
  fxSource: env.FX_RATES_SOURCE === 'ecb' ? 'ecb' : null,
  staleRunMinutes: 60,
  paymentCycles: env.PAYMENT_CYCLES !== 'off',
  postbacks: env.POSTBACKS !== 'off',
  leads: env.LEADS !== 'off',
  emails: env.EMAILS !== 'off',
  pruneRateLimits: true,
  risk: env.RISK_REFRESH !== 'off',
  learned: env.LEARNED_FRAUD_TRAIN !== 'off',
  compliance: env.COMPLIANCE_REFRESH !== 'off',
  reassignments: env.SCHEDULED_REASSIGNMENTS !== 'off',
  promoPush: env.PROMO_PUSH !== 'off',
  friends: env.FRIEND_REWARDS !== 'off',
  taskReminders: env.TASK_REMINDERS !== 'off',
  inviteReminders: env.INVITE_REMINDERS !== 'off',
  staffDigests: env.STAFF_DIGESTS !== 'off',
  webhooks: env.WEBHOOKS !== 'off',
  pushes: env.WEB_PUSH !== 'off',
  broadcasts:
    env.BROADCASTS === 'off'
      ? false
      : { emailsPerMinute: Math.max(1, Number(env.BROADCAST_EMAILS_PER_MINUTE) || 120) },
  telegram: env.TELEGRAM !== 'off',
  chatAlerts: env.CHAT_ALERTS !== 'off',
  partnerDomains: env.PARTNER_DOMAIN_CHECKS !== 'off',
  integrity:
    env.INTEGRITY_CHECK_HOUR_UTC === 'off'
      ? false
      : { hourUtc: Math.min(23, Math.max(0, Number(env.INTEGRITY_CHECK_HOUR_UTC || 1) || 0)) },
  heartbeats: { everySeconds: tickMs / 1000 },
  // The nightly totals and big competitions go on beside the rounds (step 5.3)
  longJobsApart: true,
  tiers: env.TIER_SETTLEMENT === 'off' ? false : { minutes: Number(env.TIER_SETTLEMENT_MINUTES ?? 15) },
  stats:
    env.STATS_REFRESH === 'off'
      ? false
      : {
          minutes: Number(env.STATS_REFRESH_MINUTES ?? 5),
          rebuildHourUtc:
            env.STATS_REBUILD_HOUR_UTC === 'off' ? null : Number(env.STATS_REBUILD_HOUR_UTC ?? 2),
          recentDays: 35,
        },
};
if (env.POSTBACKS_ALLOW_PRIVATE_NETWORKS === 'true')
  log.warn('POSTBACKS_ALLOW_PRIVATE_NETWORKS=true: postbacks may reach local servers (development only)');
const telemetry = await startTelemetry('worker');
const prisma = createPrismaClient();
const heartbeat = startHeartbeat(prisma, 'worker');
const stopWatching = env.SYSTEM_ALERTS === 'off' ? () => {} : startWatch(prisma);
let stopping = false;
let timer: NodeJS.Timeout | undefined;

async function loop() {
  try {
    const r = await tick(prisma, config);
    const pb = r.postbacks;
    if (
      r.queued ||
      r.ran ||
      r.staleRuns ||
      r.pending.processed ||
      r.pending.failed ||
      r.rates ||
      r.cycles ||
      r.tiers ||
      r.stats ||
      r.pruned ||
      r.reassigned.applied + r.reassigned.failed ||
      r.promo.pushed + r.promo.failed ||
      r.tradesConverted ||
      r.emails.sent + r.emails.retrying + r.emails.failed ||
      r.news.started + r.news.queued + r.news.finished + r.news.failed ||
      r.telegram.sent + r.telegram.failed + r.telegram.removed ||
      r.alerts.sent + r.alerts.retrying + r.alerts.failed ||
      r.domains.checked ||
      r.integrity.length ||
      r.failed.length ||
      pb.sent + pb.retrying + pb.failed + pb.skipped
    ) {
      log.info('round done', r);
    }
  } catch (e) {
    log.error('round failed', e);
  }
  if (!stopping) timer = setTimeout(loop, tickMs);
}

log.info('started', {
  tickSeconds: tickMs / 1000,
  syncMinutes: config.syncIntervalMinutes,
  telemetry: telemetry.enabled,
});
void loop();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopping = true;
    clearTimeout(timer);
    stopWatching();
    void heartbeat
      .stop()
      .then(() => Promise.allSettled([prisma.$disconnect(), telemetry.shutdown()]))
      .finally(() => process.exit(0));
  });
}
