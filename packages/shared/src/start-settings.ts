/**
 * Settings a production program refuses to start with (step 5.4). Every program (web app, tracker,
 * Events API, worker) calls `refuseUnsafeSettings` before it does anything else: a setting that
 * would make an install look fine while it is not stops it, with one line per setting saying why.
 *
 * What is refused, in production (NODE_ENV=production) only:
 * - A missing DATABASE_URL, or DATA_ENCRYPTION_KEYS missing or not in the "id:base64key" form
 *   (every program reads or writes secrets kept encrypted in the database).
 * - PSEUDO_TRANSLATION: puts marks around every text.
 * - Settings for tests and the simulators (ALERT_EXTRA_HOSTS, TELEGRAM_API_URL, the *_SIMULATOR_URL
 *   addresses, POSTBACKS_ALLOW_PRIVATE_NETWORKS…): they send alerts, messages and checks to a
 *   stand-in instead of the real service. Allowed only when every address of the install is on
 *   this machine (the tests of the production images).
 * - An on/off setting with a value it does not understand: most of them only notice "off", so
 *   EMAILS=false or PAYMENT_CYCLES=no would leave the job ON. Only on, off or empty.
 * - A live switch (PAYOUTS_ALLOW_LIVE…) with another value than true or false, and AI_ALLOW_LIVE
 *   without ANTHROPIC_API_KEY.
 * - A number that is not one (a port, an interval, an hour of the day).
 * - FILE_STORAGE=s3 without its bucket and keys; a mail transport missing on the programs that send.
 *
 * The web app adds its own (./production-settings in apps/web): its address, sign-in secret,
 * proxies and virus scan.
 */
import { parseKeyring } from './secret-box';

export type StartService = 'web' | 'tracker' | 'api' | 'worker';
type Env = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Settings that only make sense in tests and against the simulators */
export const TEST_ONLY_SETTINGS = [
  'ALERT_EXTRA_HOSTS',
  'PUSH_EXTRA_HOSTS',
  'TELEGRAM_API_URL',
  'POSTBACKS_ALLOW_PRIVATE_NETWORKS',
  'TRACKER_DEV_LANDING',
  'AI_SIMULATOR_URL',
  'APPS_SIMULATOR_URL',
  'IDENTITY_SIMULATOR_URL',
  'IDENTITY_SIM_WEBHOOK_URL',
  'PAYOUT_SIMULATOR_URL',
  'FB_CLI_PRINT_INVITE_LINK',
  'MT_SIM_ALLOW_PRODUCTION',
] as const;

/** Jobs and features that are on unless set to off */
export const ON_OFF_SETTINGS = [
  'BROADCASTS',
  'CHAT_ALERTS',
  'COMPLIANCE_REFRESH',
  'EMAILS',
  'FRIEND_REWARDS',
  'INVITE_REMINDERS',
  'LEADS',
  'LEARNED_FRAUD_TRAIN',
  'PARTNER_DOMAIN_CHECKS',
  'PAYMENT_CYCLES',
  'POSTBACKS',
  'PROMO_PUSH',
  'REPORT_SCHEDULES',
  'RISK_REFRESH',
  'SCHEDULED_REASSIGNMENTS',
  'STAFF_DIGESTS',
  'STAFF_IP_ALLOWLIST',
  'STATS_REFRESH',
  'SYSTEM_ALERTS',
  'TASK_REMINDERS',
  'TELEGRAM',
  'TIER_SETTLEMENT',
  'WEBHOOKS',
  'WEB_PUSH',
] as const;

/** true or false (or empty for the default) */
export const TRUE_FALSE_SETTINGS = [
  'AI_ALLOW_LIVE',
  'APPS_ALLOW_LIVE',
  'IDENTITY_ALLOW_LIVE',
  'PAYOUTS_ALLOW_LIVE',
  'FRIENDS_ALLOW_CASH',
  'COOKIE_SECURE',
  'STAFF_2FA_REQUIRED',
  'SMTP_SECURE',
  'S3_PATH_STYLE',
] as const;

type NumberRule = { min: number; max?: number; whole?: boolean; off?: boolean };
const PORT: NumberRule = { min: 1, max: 65535, whole: true };
const HOUR: NumberRule = { min: 0, max: 23, whole: true, off: true };
const SOME: NumberRule = { min: 0 };
const MORE: NumberRule = { min: 1 };

export const NUMBER_SETTINGS: Record<string, NumberRule> = {
  PORT,
  API_PORT: PORT,
  TRACKER_PORT: PORT,
  SMTP_PORT: PORT,
  CLAMAV_PORT: PORT,
  CONNECTOR_TICK_SECONDS: MORE,
  CONNECTOR_SYNC_MINUTES: MORE,
  STATS_REFRESH_MINUTES: MORE,
  TIER_SETTLEMENT_MINUTES: MORE,
  IDENTITY_CHECK_SECONDS: MORE,
  PAYOUT_CHECK_SECONDS: MORE,
  BROADCAST_EMAILS_PER_MINUTE: MORE,
  API_RATE_LIMIT_PER_MINUTE: MORE,
  API_FAILED_REQUESTS_PER_MINUTE: MORE,
  TRACKER_RATE_LIMIT_PER_MINUTE: SOME,
  TRACKER_VIEW_LIMIT_PER_MINUTE: SOME,
  TRACKER_SETTINGS_CACHE_SECONDS: SOME,
  UPLOAD_SCAN_TIMEOUT_MS: MORE,
  OTEL_METRIC_EXPORT_INTERVAL: { min: 1000 },
  OTEL_TRACES_SAMPLER_ARG: { min: 0, max: 1 },
  CONNECTOR_FULL_SYNC_HOUR_UTC: HOUR,
  STATS_REBUILD_HOUR_UTC: HOUR,
  INTEGRITY_CHECK_HOUR_UTC: HOUR,
};

const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'];

const set = (env: Env, name: string) => (env[name] ?? '').trim();

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** Every address of the install is on this machine: the tests of the production images */
export function localInstall(env: Env): boolean {
  const urls = ['BETTER_AUTH_URL', 'NEXT_PUBLIC_APP_URL', 'APP_URL', 'TRACKER_URL']
    .map((n) => set(env, n))
    .filter(Boolean);
  return urls.length > 0 && urls.every((u) => LOCAL_HOSTS.has(hostOf(u) ?? ''));
}

function numberProblem(name: string, value: string, rule: NumberRule): string | null {
  if (rule.off && value === 'off') return null;
  const n = Number(value);
  const range = rule.max !== undefined ? `from ${rule.min} to ${rule.max}` : `${rule.min} or more`;
  if (
    !Number.isFinite(n) ||
    n < rule.min ||
    (rule.max !== undefined && n > rule.max) ||
    (rule.whole && !Number.isInteger(n))
  )
    return `${name}: “${value}” is not a ${rule.whole ? 'whole number' : 'number'} ${range}${rule.off ? ', or off' : ''}`;
  return null;
}

/** What is wrong with this program's settings; empty outside production. */
export function startSettingProblems(service: StartService, env: Env = process.env): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const problems: string[] = [];

  if (!set(env, 'DATABASE_URL')) problems.push('DATABASE_URL: the database address is not set');
  try {
    parseKeyring(env.DATA_ENCRYPTION_KEYS);
  } catch (e) {
    problems.push(
      `DATA_ENCRYPTION_KEYS: ${(e as Error).message.replace(/^DATA_ENCRYPTION_KEYS:?\s*/, '')}; the same keys on every program`,
    );
  }

  if (set(env, 'PSEUDO_TRANSLATION'))
    problems.push('PSEUDO_TRANSLATION: only for finding untranslated texts; remove it');

  if (!localInstall(env))
    for (const name of TEST_ONLY_SETTINGS) {
      const v = set(env, name);
      if (v && v !== 'false' && v !== '0')
        problems.push(`${name}: for tests and the simulators only; remove it on a real install`);
    }

  for (const name of ON_OFF_SETTINGS) {
    const v = set(env, name);
    if (v && v !== 'on' && v !== 'off')
      problems.push(
        `${name}: “${v}” is not understood (on unless “off”); write on or off, or leave it empty`,
      );
  }
  for (const name of TRUE_FALSE_SETTINGS) {
    const v = set(env, name);
    if (v && v !== 'true' && v !== 'false')
      problems.push(`${name}: “${v}” is not understood; write true or false, or leave it empty`);
  }
  for (const [name, rule] of Object.entries(NUMBER_SETTINGS)) {
    const v = set(env, name);
    const p = v ? numberProblem(name, v, rule) : null;
    if (p) problems.push(p);
  }
  const level = set(env, 'LOG_LEVEL').toLowerCase();
  if (level && !LOG_LEVELS.includes(level))
    problems.push(`LOG_LEVEL: “${level}” is not one of ${LOG_LEVELS.join(', ')}`);

  const otel = set(env, 'OTEL_EXPORTER_OTLP_ENDPOINT');
  if (otel && !/^https?:\/\/[^/]/.test(otel))
    problems.push('OTEL_EXPORTER_OTLP_ENDPOINT: an http(s) address of the collector');

  if (
    set(env, 'AI_ALLOW_LIVE') === 'true' &&
    !set(env, 'ANTHROPIC_API_KEY') &&
    (service === 'web' || service === 'worker')
  )
    problems.push(
      'AI_ALLOW_LIVE=true needs ANTHROPIC_API_KEY; leave AI_ALLOW_LIVE empty until the key is there',
    );

  const fx = set(env, 'FX_RATES_SOURCE');
  if (fx && fx !== 'ecb' && fx !== 'off')
    problems.push(`FX_RATES_SOURCE: “${fx}” is not understood; ecb, or empty for none`);

  if (service === 'web') {
    const storage = set(env, 'FILE_STORAGE').toLowerCase();
    if (storage && storage !== 'local' && storage !== 's3')
      problems.push(`FILE_STORAGE: “${storage}” is not local or s3`);
    if (storage === 's3') {
      const missing = ['S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].filter(
        (n) => !set(env, n),
      );
      if (missing.length) problems.push(`FILE_STORAGE=s3 needs ${missing.join(', ')}`);
    }
  }
  // The programs that send email: web (sign-in codes, invitations) and the worker (everything else)
  if (
    (service === 'web' || service === 'worker') &&
    !set(env, 'SMTP_HOST') &&
    !set(env, 'RESEND_API_KEY') &&
    env.EMAIL_SERVICES !== 'back-office'
  )
    problems.push(
      'SMTP_HOST or RESEND_API_KEY (or EMAIL_SERVICES=back-office, with the services in Admin → Email services): no way to send email (sign-in codes, invitations, alerts)',
    );
  if (env.EMAIL_SERVICES && env.EMAIL_SERVICES !== 'back-office')
    problems.push('EMAIL_SERVICES: only "back-office" or empty');
  if ((service === 'web' || service === 'worker') && !set(env, 'EMAIL_FROM'))
    problems.push(
      'EMAIL_FROM: the sender of every email, e.g. "Funded Beyond Partners <partners@example.com>"',
    );
  if (service === 'tracker' || service === 'web')
    if (set(env, 'IP_HASH_SECRET').length < 32)
      problems.push('IP_HASH_SECRET: at least 32 random characters, the same on the web app and the tracker');
  return problems;
}

/**
 * Stops the program when a setting is unsafe, naming each one. `extra` adds a program's own checks.
 * The values themselves are never printed.
 */
export function refuseUnsafeSettings(
  service: StartService,
  opts: {
    env?: Env;
    extra?: string[];
    log?: (line: string) => void;
    exit?: (code: number) => never;
  } = {},
): void {
  const problems = [...startSettingProblems(service, opts.env), ...(opts.extra ?? [])];
  if (!problems.length) return;
  const log = opts.log ?? ((l: string) => console.error(l));
  for (const p of problems) log(`not started, a setting is missing or unsafe: ${p}`);
  (opts.exit ?? ((c: number) => process.exit(c)))(1);
}
