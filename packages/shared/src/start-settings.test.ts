import { describe, expect, it } from 'vitest';
import { localInstall, refuseUnsafeSettings, startSettingProblems } from './start-settings';

// A key of 32 zero bytes: test only
const KEYS = `k1:${Buffer.alloc(32).toString('base64')}`;
const GOOD = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://db/fb',
  DATA_ENCRYPTION_KEYS: KEYS,
  BETTER_AUTH_URL: 'https://partners.example.com',
  TRACKER_URL: 'https://go.example.com',
  SMTP_HOST: 'smtp.example.com',
  EMAIL_FROM: 'Partners <partners@example.com>',
  IP_HASH_SECRET: 'x'.repeat(32),
};
const problems = (service: Parameters<typeof startSettingProblems>[0], env: Record<string, string>) =>
  startSettingProblems(service, { ...GOOD, ...env });
const names = (list: string[]) => list.map((p) => p.split(/[:= ]/)[0]);

describe('settings a production program refuses to start with (step 5.4)', () => {
  it('accepts a complete install, and checks nothing outside production', () => {
    for (const s of ['web', 'tracker', 'api', 'worker'] as const) expect(problems(s, {})).toEqual([]);
    expect(startSettingProblems('worker', { NODE_ENV: 'development', PSEUDO_TRANSLATION: '1' })).toEqual([]);
  });

  it('needs the database and the encryption keys on every program, the tracker included', () => {
    for (const s of ['web', 'tracker', 'api', 'worker'] as const) {
      expect(names(problems(s, { DATA_ENCRYPTION_KEYS: '' }))).toEqual(['DATA_ENCRYPTION_KEYS']);
      expect(names(problems(s, { DATABASE_URL: '' }))).toEqual(['DATABASE_URL']);
    }
    const [bad] = problems('tracker', { DATA_ENCRYPTION_KEYS: 'k1:c2hvcnQ=' });
    expect(bad).toMatch(/^DATA_ENCRYPTION_KEYS: key "k1" must be 32 bytes/);
    expect(bad).not.toContain('c2hvcnQ');
  });

  it('refuses PSEUDO_TRANSLATION always, and test settings unless every address is on this machine', () => {
    expect(names(problems('web', { PSEUDO_TRANSLATION: '1' }))).toEqual(['PSEUDO_TRANSLATION']);
    const test = { ALERT_EXTRA_HOSTS: '127.0.0.1:4010', TELEGRAM_API_URL: 'http://127.0.0.1:4010/telegram' };
    expect(names(problems('worker', test))).toEqual(['ALERT_EXTRA_HOSTS', 'TELEGRAM_API_URL']);
    expect(names(problems('tracker', { TRACKER_DEV_LANDING: '1' }))).toEqual(['TRACKER_DEV_LANDING']);
    expect(names(problems('web', { PAYOUT_SIMULATOR_URL: 'http://127.0.0.1:4010/payouts' }))).toEqual([
      'PAYOUT_SIMULATOR_URL',
    ]);
    // The tests of the production images: every address is localhost
    const local = { BETTER_AUTH_URL: 'http://localhost:3100', TRACKER_URL: 'http://localhost:3200' };
    expect(problems('worker', { ...test, ...local, POSTBACKS_ALLOW_PRIVATE_NETWORKS: 'true' })).toEqual([]);
    expect(problems('web', { ...local, PSEUDO_TRANSLATION: '1' })).toHaveLength(1);
    // One real address is enough to refuse them
    expect(localInstall({ ...local, APP_URL: 'https://partners.example.com' })).toBe(false);
    expect(localInstall({})).toBe(false);
  });

  it('refuses on/off values it does not understand: EMAILS=false would leave the emails on', () => {
    const [p] = problems('worker', { EMAILS: 'false' });
    expect(p).toBe('EMAILS: “false” is not understood (on unless “off”); write on or off, or leave it empty');
    expect(names(problems('worker', { PAYMENT_CYCLES: 'no', SYSTEM_ALERTS: 'OFF' }))).toEqual([
      'PAYMENT_CYCLES',
      'SYSTEM_ALERTS',
    ]);
    expect(problems('worker', { EMAILS: 'off', WEBHOOKS: 'on' })).toEqual([]);
  });

  it('refuses a live switch that is not true or false, and live AI without its key', () => {
    expect(names(problems('web', { PAYOUTS_ALLOW_LIVE: '1' }))).toEqual(['PAYOUTS_ALLOW_LIVE']);
    expect(problems('web', { PAYOUTS_ALLOW_LIVE: 'true', IDENTITY_ALLOW_LIVE: 'false' })).toEqual([]);
    expect(names(problems('worker', { AI_ALLOW_LIVE: 'true' }))).toEqual(['AI_ALLOW_LIVE']);
    expect(problems('worker', { AI_ALLOW_LIVE: 'true', ANTHROPIC_API_KEY: 'test-key' })).toEqual([]);
  });

  it('refuses numbers that are not numbers, out of range, or hours of the day past 23', () => {
    expect(problems('worker', { CONNECTOR_TICK_SECONDS: 'thirty' })).toEqual([
      'CONNECTOR_TICK_SECONDS: “thirty” is not a number 1 or more',
    ]);
    expect(problems('worker', { STATS_REBUILD_HOUR_UTC: '24' })).toEqual([
      'STATS_REBUILD_HOUR_UTC: “24” is not a whole number from 0 to 23, or off',
    ]);
    expect(names(problems('api', { API_PORT: '0' }))).toEqual(['API_PORT']);
    expect(problems('worker', { STATS_REBUILD_HOUR_UTC: 'off', CONNECTOR_TICK_SECONDS: '10' })).toEqual([]);
    expect(names(problems('web', { LOG_LEVEL: 'verbose' }))).toEqual(['LOG_LEVEL']);
  });

  it('needs a way to send email on the web app and the worker, and the S3 settings with FILE_STORAGE=s3', () => {
    expect(names(problems('worker', { SMTP_HOST: '' }))).toEqual(['SMTP_HOST']);
    expect(problems('worker', { SMTP_HOST: '', RESEND_API_KEY: 'test-key' })).toEqual([]);
    // The services are set in the back office (Admin → Email services, step 5.8)
    expect(problems('web', { SMTP_HOST: '', EMAIL_SERVICES: 'back-office' })).toEqual([]);
    expect(names(problems('web', { EMAIL_SERVICES: 'yes' }))).toEqual(['EMAIL_SERVICES']);
    expect(problems('tracker', { SMTP_HOST: '', EMAIL_FROM: '' })).toEqual([]);
    expect(problems('web', { FILE_STORAGE: 's3', S3_BUCKET: 'b' })).toEqual([
      'FILE_STORAGE=s3 needs S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY',
    ]);
    expect(names(problems('tracker', { IP_HASH_SECRET: 'short' }))).toEqual(['IP_HASH_SECRET']);
  });

  it('stops the program with one line per setting, adding its own checks', () => {
    const lines: string[] = [];
    let code = -1;
    expect(() =>
      refuseUnsafeSettings('worker', {
        env: { ...GOOD, EMAILS: 'false' },
        extra: ['UPLOAD_SCAN: clamav or off'],
        log: (l) => lines.push(l),
        exit: (c) => {
          code = c;
          throw new Error('stopped');
        },
      }),
    ).toThrow('stopped');
    expect(code).toBe(1);
    expect(lines).toEqual([
      'not started, a setting is missing or unsafe: EMAILS: “false” is not understood (on unless “off”); write on or off, or leave it empty',
      'not started, a setting is missing or unsafe: UPLOAD_SCAN: clamav or off',
    ]);
    refuseUnsafeSettings('worker', {
      env: GOOD,
      exit: () => {
        throw new Error('should start');
      },
    });
  });
});
