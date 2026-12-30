/**
 * Heartbeats, System health, the alerts and the repeated check of partners' own domains (BEY-22,
 * BEY-9), against the real database. No provider is called: chat and push go to a stand-in.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  beat,
  createWatch,
  type HealthItem,
  JOBS,
  jobStarted,
  recheckPartnerDomains,
  recordJobs,
  SERVICES,
  type SystemHealth,
  systemHealth,
  watchSystem,
} from '../src';
import { prisma, removeBrand, run, testBrand, withRows } from './helpers';

const NOW = new Date('2026-12-17T12:00:00Z');
const before = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

/** Runs inside a transaction that is always undone: heartbeats are shared with a running system. */
async function undone(work: (db: PrismaClient) => Promise<void>) {
  const stop = new Error('undo');
  await prisma
    .$transaction(async (tx) => {
      await work(tx as unknown as PrismaClient);
      throw stop;
    })
    .catch((e) => {
      if (e !== stop) throw e;
    });
}

type Beat = Prisma.SystemHeartbeatGetPayload<object>;
const row = (x: Partial<Beat> & Pick<Beat, 'kind' | 'name'>): Beat => ({
  key: x.kind === 'JOB' ? `job:${x.name}` : `service:${x.name}:one`,
  startedAt: before(600),
  lastAt: before(0.3),
  lastOkAt: before(0.3),
  lastWorkAt: before(5),
  lastErrorAt: null,
  lastError: null,
  failures: 0,
  durationMs: 10,
  everySeconds: 30,
  info: {},
  instance: null,
  ...x,
});
/** A system in which everything runs */
const healthy = () => [
  ...Object.keys(SERVICES).map((name) => row({ kind: 'SERVICE', name })),
  ...Object.keys(JOBS).map((name) => row({ kind: 'JOB', name })),
];
const healthWith = async (change: (beats: Beat[]) => Beat[]) => {
  const h = await systemHealth(withRows('systemHeartbeat', change(healthy())), {
    now: NOW,
    env: { NODE_ENV: 'production', SMTP_HOST: 'localhost' },
  });
  return (key: string) => h.items.find((i) => i.key === key) as HealthItem;
};
const swap = (key: string, x: Partial<Beat>) => (beats: Beat[]) =>
  beats.map((b) => (b.key === key ? { ...b, ...x } : b));

describe('heartbeats', () => {
  it('keep when a job ran, had work and failed, and how often in a row', async () => {
    await undone(async (db) => {
      const read = () => db.systemHeartbeat.findUniqueOrThrow({ where: { key: 'job:emails' } });
      await recordJobs(db, [{ job: 'emails', startedAt: before(3), ms: 12.4, worked: true }], 30, before(3));
      expect(await read()).toMatchObject({
        kind: 'JOB',
        lastAt: before(3),
        lastOkAt: before(3),
        lastWorkAt: before(3),
        failures: 0,
        durationMs: 12,
        everySeconds: 30,
      });
      await recordJobs(db, [{ job: 'emails', error: 'No route' }], 30, before(2));
      await recordJobs(db, [{ job: 'emails', error: 'No route to host' }], 30, before(1));
      expect(await read()).toMatchObject({
        lastAt: before(1),
        lastOkAt: before(3),
        lastErrorAt: before(1),
        lastError: 'No route to host',
        failures: 2,
      });
      await jobStarted(db, 'emails', before(1));
      expect((await read()).info).toEqual({ running: true });
      await recordJobs(db, [{ job: 'emails' }], 30, NOW);
      expect(await read()).toMatchObject({ failures: 0, lastOkAt: NOW, lastWorkAt: before(3), info: {} });
    });
  });

  it('say when they could not be written, and keep the last of one job’s runs (step 5.3)', async () => {
    const away = { $executeRaw: () => Promise.reject(new Error('Can’t reach database server')) };
    expect(await recordJobs(away as unknown as PrismaClient, [{ job: 'emails' }], 30, NOW)).toBe(false);
    await undone(async (db) => {
      // Kept from a round the database missed, then the next round's run of the same job
      const runs = [
        { job: 'emails' as const, error: 'Can’t reach database server' },
        { job: 'emails' as const, worked: true },
      ];
      expect(await recordJobs(db, runs, 30, NOW)).toBe(true);
      expect(await db.systemHeartbeat.findUniqueOrThrow({ where: { key: 'job:emails' } })).toMatchObject({
        lastOkAt: NOW,
        lastWorkAt: NOW,
        failures: 0,
      });
    });
  });

  it('keep each server of a program apart, and say when one was stopped on purpose', async () => {
    await undone(async (db) => {
      await beat(db, 'tracker', { instance: `a-${run}`, startedAt: before(9) });
      await beat(db, 'tracker', { instance: `b-${run}`, startedAt: before(5), stopped: true });
      const rows = await db.systemHeartbeat.findMany({
        where: { key: { contains: run } },
        orderBy: { key: 'asc' },
      });
      expect(rows.map((r) => [r.name, (r.info as { stopped?: boolean })?.stopped ?? false])).toEqual([
        ['tracker', false],
        ['tracker', true],
      ]);
    });
  });

  it('say which version each program runs (6.69)', async () => {
    await undone(async (db) => {
      await beat(db, 'api', { instance: `v-${run}`, startedAt: before(3), version: 'abc1234def' });
      await beat(db, 'worker', { instance: `w-${run}`, startedAt: before(3), version: null, stopped: true });
      const rows = await db.systemHeartbeat.findMany({
        where: { key: { contains: run } },
        orderBy: { key: 'asc' },
      });
      expect(rows.map((r) => r.info)).toEqual([{ version: 'abc1234def' }, { stopped: true }]);
    });
  });
});

describe('System health', () => {
  it('says that everything runs when it does', async () => {
    const item = await healthWith((b) => b);
    for (const name of Object.keys(SERVICES)) expect(item(`service:${name}`).status).toBe('ok');
    for (const name of Object.keys(JOBS)) expect(item(`job:${name}`).status).toBe('ok');
    expect(item('service:tracker').summary).toBe('Running for 10 hours');
  });

  it('notices a program that stopped, after three minutes', async () => {
    expect(
      (await healthWith(swap('service:tracker:one', { lastAt: before(2) })))('service:tracker').status,
    ).toBe('ok');
    const item = await healthWith(swap('service:tracker:one', { lastAt: before(4) }));
    expect(item('service:tracker')).toMatchObject({
      status: 'down',
      summary: 'Stopped answering 4 minutes ago',
    });
    expect((await healthWith((b) => b.filter((x) => x.name !== 'api')))('service:api')).toMatchObject({
      status: 'down',
      lastAt: null,
    });
  });

  it('shows the version each program runs, and says when its servers differ (6.69)', async () => {
    const item = await healthWith((b) => [
      ...b.map((x) => (x.key === 'service:api:one' ? { ...x, info: { version: 'abc1234' } } : x)),
      row({
        kind: 'SERVICE',
        name: 'web',
        key: 'service:web:two',
        lastAt: before(1),
        info: { version: 'new5678' },
      }),
    ]);
    expect(item('service:api')).toMatchObject({ status: 'ok', version: 'abc1234' });
    expect(item('service:tracker').version).toBeNull();
    expect(item('service:web')).toMatchObject({ status: 'ok', version: 'new5678' });
    const both = await healthWith((b) => [
      ...b.map((x) => (x.key === 'service:web:one' ? { ...x, info: { version: 'old1234' } } : x)),
      row({
        kind: 'SERVICE',
        name: 'web',
        key: 'service:web:two',
        lastAt: before(1),
        info: { version: 'new5678' },
      }),
    ]);
    expect(both('service:web').versions?.sort()).toEqual(['new5678', 'old1234']);
    expect(both('service:web').summary).toMatch(/its servers run different versions$/);
  });

  it('does not call a restart a failure, or one lost server of two an outage', async () => {
    const restart = await healthWith(swap('service:api:one', { lastAt: before(1), info: { stopped: true } }));
    expect(restart('service:api')).toMatchObject({ status: 'ok', summary: 'Restarting' });
    const lost = await healthWith((b) => [
      ...b,
      row({ kind: 'SERVICE', name: 'web', key: 'service:web:two', lastAt: before(20) }),
    ]);
    expect(lost('service:web')).toMatchObject({
      status: 'warn',
      summary: '1 of 2 servers stopped answering 20 minutes ago',
    });
  });

  it('blames the jobs and queues of a stopped worker on the worker', async () => {
    const item = await healthWith((b) =>
      b.map((x) =>
        x.name === 'worker' || (x.kind === 'JOB' && x.name !== 'scheduled_reports')
          ? { ...x, lastAt: before(60) }
          : x,
      ),
    );
    expect(item('service:worker').status).toBe('down');
    expect(item('job:emails')).toMatchObject({ status: 'down', because: 'service:worker' });
    expect(item('job:scheduled_reports')).toMatchObject({ status: 'ok' });
    expect(item('queue:emails').because).toBe('service:worker');
  });

  it('notices a job that fails again and again, one that is stuck, and those waiting for it', async () => {
    const failing = await healthWith(swap('job:emails', { failures: 4, lastError: 'SMTP is away' }));
    expect(failing('job:emails')).toMatchObject({
      status: 'warn',
      summary: 'Failed 4 times in a row: SMTP is away',
    });
    expect((await healthWith(swap('job:emails', { failures: 2 })))('job:emails').status).toBe('ok');

    const stuck = await healthWith((b) =>
      b.map((x) =>
        x.kind !== 'JOB' || x.name === 'scheduled_reports'
          ? x
          : x.name === 'postbacks'
            ? { ...x, startedAt: before(30), lastAt: before(31), info: { running: true } }
            : { ...x, lastAt: before(31) },
      ),
    );
    expect(stuck('job:postbacks')).toMatchObject({
      status: 'down',
      summary: 'Stuck: running for 30 minutes',
    });
    expect(stuck('job:postbacks').because).toBeUndefined();
    expect(stuck('job:emails')).toMatchObject({ status: 'down', because: 'job:postbacks' });
    // Reading a whole platform may take longer
    const sync = await healthWith(swap('job:sync', { startedAt: before(30), info: { running: true } }));
    expect(sync('job:sync')).toMatchObject({ status: 'ok', summary: 'Running for 30 minutes' });
  });

  it('shows a job that is turned off as off, with its queue', async () => {
    const item = await healthWith(swap('job:postbacks', { info: { off: true } }));
    expect(item('job:postbacks').status).toBe('off');
    expect(item('queue:postbacks').status).toBe('off');
  });

  it('says when no email can be sent at all', async () => {
    const h = await systemHealth(withRows('systemHeartbeat', healthy()), {
      now: NOW,
      env: { NODE_ENV: 'production' },
    });
    expect(h.items.find((i) => i.key === 'queue:emails')).toMatchObject({
      status: 'down',
      summary: 'No mail server is set, so no email is sent',
    });
  });

  it('notices a platform that was not read for hours, and a check that found a difference', async () => {
    const { brandId } = await testBrand('src');
    try {
      const c = await prisma.connector.create({
        data: {
          brandId,
          platform: 'match_trader',
          environment: 'SIMULATOR',
          status: 'ACTIVE',
          name: `MT ${run}`,
          lastSyncAt: before(100),
        },
      });
      const key = `connector:${c.id}`;
      const late = (await healthWith((b) => b))(key);
      expect(late).toMatchObject({ status: 'warn', brandId });
      expect(late.summary).toContain('Last read 2 hours ago; it should be every 15 minutes');
      await prisma.connector.update({
        where: { id: c.id },
        data: { lastSyncAt: before(500), lastError: 'HTTP 401' },
      });
      const down = (await healthWith((b) => b))(key);
      expect(down.status).toBe('down');
      expect(down.summary).toContain('HTTP 401');
      await prisma.connector.update({ where: { id: c.id }, data: { status: 'PAUSED' } });
      expect((await healthWith((b) => b))(key).status).toBe('off');
      await prisma.connector.delete({ where: { id: c.id } });

      await prisma.integrityCheck.create({
        data: { brandId, status: 'DIFFERENT', differences: 2, startedAt: before(60), finishedAt: before(59) },
      });
      expect((await healthWith((b) => b))(`integrity:${brandId}`)).toMatchObject({
        status: 'down',
        summary: 'The check found 2 differences',
      });
    } finally {
      await removeBrand(brandId);
    }
  });
});

describe('telling staff', () => {
  const KEY = `test:${run}`;
  const staffEmail = `ops.staff.${run}@fb.test`;
  let staffId = '';
  const sent: string[] = [];
  const away = (async (url: string | URL) => {
    sent.push(String(url));
    return new Response('ok');
  }) as typeof fetch;
  const state = (status: HealthItem['status'], summary = 'Stopped', x: Partial<HealthItem> = {}) =>
    ({
      status: 'down',
      at: NOW,
      items: [{ key: KEY, group: 'programs', label: 'Test part', status, summary, lastAt: null, ...x }],
    }) as SystemHealth;
  const look = (health: SystemHealth, now: Date, x: object = {}) =>
    watchSystem(prisma, {
      now,
      health,
      only: [KEY],
      fetch: away,
      env: { CHAT_ALERTS: 'off', WEB_PUSH: 'off' },
      ...x,
    });
  const mails = () =>
    prisma.emailMessage.findMany({
      // Only this test's part: the running app's own watch may tell the same staff about real parts
      // meanwhile (on a new install, that the worker has not started)
      where: { toEmail: staffEmail, kind: 'system_alert', subject: { contains: 'Test part' } },
      orderBy: { createdAt: 'asc' },
    });
  const clear = async () => {
    const ids = (await prisma.systemIncident.findMany({ where: { key: KEY } })).map((i) => i.id);
    for (const id of ids) {
      await prisma.notification.deleteMany({ where: { dedupeKey: { contains: `incident:${id}` } } });
      await prisma.emailMessage.deleteMany({ where: { dedupeKey: { contains: `incident:${id}` } } });
    }
    await prisma.systemIncident.deleteMany({ where: { key: KEY } });
  };

  beforeAll(async () => {
    staffId = (
      await prisma.user.create({
        data: {
          email: staffEmail,
          name: 'Ops Staff',
          role: 'ADMIN',
          status: 'ACTIVE',
          staffRole: 'super_admin',
        },
      })
    ).id;
  });
  afterEach(clear);
  afterAll(async () => {
    await prisma.user.delete({ where: { id: staffId } });
  });

  it('opens an incident once, reminds after a day, and says when it works again', async () => {
    const h1 = NOW;
    const later = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
    // Two programs look at the same moment
    const both = await Promise.all([look(state('down'), h1), look(state('down'), h1)]);
    expect(both.flatMap((r) => r.opened)).toEqual([KEY]);
    expect((await look(state('down'), later(1))).opened).toEqual([]);
    expect((await mails()).map((m) => m.subject)).toEqual(['Attention: Test part: Stopped']);
    expect(
      await prisma.notification.count({
        where: {
          userId: staffId,
          kind: 'system.opened',
          title: { contains: 'Test part' },
        },
      }),
    ).toBe(1);

    expect((await look(state('down', 'Stopped yesterday'), later(25))).reminded).toEqual([KEY]);
    expect((await look(state('down'), later(26))).reminded).toEqual([]);
    expect((await look(state('ok', 'Running'), later(27))).resolved).toEqual([KEY]);
    expect((await look(state('ok', 'Running'), later(28))).resolved).toEqual([]);
    expect((await mails()).map((m) => m.subject)).toEqual([
      'Attention: Test part: Stopped',
      'Attention: Test part: Stopped yesterday',
      'Solved: Test part: fine again',
    ]);
    // Sent by itself, not left for the worker
    expect((await mails()).every((m) => m.status !== 'QUEUED' || m.attempts > 0)).toBe(true);
    const incident = await prisma.systemIncident.findFirstOrThrow({ where: { key: KEY } });
    expect(incident.resolvedAt).toEqual(later(27));
  });

  it('tells again when something gets worse, and opens a new incident the next time', async () => {
    await look(state('warn', 'Late'), NOW);
    expect((await look(state('down', 'Away'), before(-5))).reminded).toEqual([KEY]);
    expect((await look(state('down', 'Away'), before(-6))).reminded).toEqual([]);
    await look(state('ok'), before(-10));
    expect((await look(state('warn', 'Late'), before(-20))).opened).toEqual([KEY]);
    expect(await prisma.systemIncident.count({ where: { key: KEY } })).toBe(2);
  });

  it('stays silent about what another part caused, what is shown only, and while starting', async () => {
    expect((await look(state('down', 'x', { because: 'service:worker' }), NOW)).opened).toEqual([]);
    expect((await look(state('warn', 'x', { quiet: true }), NOW)).opened).toEqual([]);
    expect((await look(state('down'), NOW, { settling: true })).opened).toEqual([]);
    expect((await look(state('unknown'), NOW)).opened).toEqual([]);
    expect(await mails()).toEqual([]);
  });

  it('closes quietly when staff turn the part off or remove it', async () => {
    await look(state('down'), NOW);
    expect((await look(state('off'), before(-5))).resolved).toEqual([KEY]);
    await look(state('down'), before(-10));
    expect((await look({ ...state('ok'), items: [] }, before(-15))).resolved).toEqual([KEY]);
    expect((await mails()).map((m) => m.subject)).toEqual([
      'Attention: Test part: Stopped',
      'Attention: Test part: Stopped',
    ]);
  });

  it('writes to the last known people itself when the database is away', async () => {
    let up = true;
    const written: string[] = [];
    const db = new Proxy(prisma, {
      get(target, key) {
        if (key === '$queryRaw' && !up) return () => Promise.reject(new Error('ECONNREFUSED'));
        // Only the test's own person is told
        if (key === 'user')
          return {
            findMany: async (q: object) =>
              (await target.user.findMany(q as never)).filter((u) => !u.email || u.email === staffEmail),
          };
        if (key === 'alertChannel') return { findMany: async () => [] };
        const v = Reflect.get(target, key);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as PrismaClient;
    const health = state('ok');
    const round = createWatch(db, {
      databaseAlerts: true,
      startedAt: before(60),
      health,
      only: [KEY],
      env: { CHAT_ALERTS: 'off', WEB_PUSH: 'off' },
      sendMail: async (m) => {
        written.push(`${m.to}: ${m.subject}`);
        return { ok: true, transport: 'smtp' };
      },
    });
    await round(before(5));
    up = false;
    expect(await round(before(4))).toBeNull();
    await round(before(3));
    expect(written).toEqual([]); // could still be a restart
    await round(before(2));
    await round(before(1));
    expect(written).toEqual([`${staffEmail}: Attention: Database: does not answer since 11:56 UTC`]);
    up = true;
    await round(NOW);
    expect(written[1]).toBe(`${staffEmail}: Solved: Database: answers again`);
    expect(written).toHaveLength(2);
    // The others' heartbeats are as old as the outage: not a failure of theirs at once
    health.items[0].status = 'down';
    expect((await round(before(-1)))?.opened).toEqual([]);
    expect((await round(before(-3)))?.opened).toEqual([KEY]);
  });
});

describe('partners’ own domains', () => {
  let brandId = '';
  let partner: Awaited<ReturnType<typeof testBrand>>['partners'][number];
  const domain = `go.ops${run}.example`;
  const OURS = `track.ops${run}.example`;
  const gone = { resolveTxt: () => Promise.reject(Object.assign(new Error('x'), { code: 'ENODATA' })) };
  const there = { resolveTxt: async () => [['fb-verify=token']] };
  const recheck = (now: Date, resolver: typeof there, answers: string[]) =>
    recheckPartnerDomains(prisma, {
      now,
      resolver,
      reach: async (d) => answers.includes(d),
      affiliateIds: [partner.id],
    });
  const read = () => prisma.partnerDomain.findUniqueOrThrow({ where: { domain } });
  const mail = async () =>
    (
      await prisma.emailMessage.findMany({
        where: { affiliateId: partner.id },
        orderBy: { createdAt: 'asc' },
      })
    ).map((m) => m.kind);
  const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

  beforeAll(async () => {
    const t = await testBrand('dom');
    brandId = t.brandId;
    partner = t.partners[0];
    await prisma.brand.update({ where: { id: brandId }, data: { trackingDomain: OURS } });
    await prisma.partnerDomain.create({
      data: { brandId, affiliateId: partner.id, domain, verifyToken: 'token', createdAt: NOW },
    });
  });
  afterAll(async () => {
    await prisma.emailMessage.deleteMany({ where: { affiliateId: partner.id } });
    await prisma.partnerDomain.deleteMany({ where: { affiliateId: partner.id } });
    await removeBrand(brandId);
    await prisma.$disconnect();
  });

  it('turns a new domain on when its record appears, and tells the partner', async () => {
    expect(await recheck(at(0), gone, [])).toMatchObject({ checked: 1, activated: 0 });
    expect((await read()).lastError).toContain('No TXT record');
    expect((await recheck(at(0.2), there, [])).checked).toBe(0); // not before half an hour
    expect(await recheck(at(0.6), there, [])).toMatchObject({ checked: 1, activated: 1 });
    expect(await read()).toMatchObject({ status: 'ACTIVE', lastError: null });
    expect(await mail()).toEqual(['domain_active']);
  });

  it('tells the partner once when the domain does not lead to us for a day, and forgets it when it does', async () => {
    expect((await recheck(at(2), there, [OURS, domain])).checked).toBe(0); // once a day
    expect(await recheck(at(25), gone, [OURS, domain])).toMatchObject({ checked: 1, failing: 0 });
    // Its record is there, but people who click do not get to us
    expect(await recheck(at(50), there, [OURS])).toMatchObject({ failing: 1 });
    expect(await mail()).toEqual(['domain_active']);
    expect(await recheck(at(51.5), there, [OURS])).toMatchObject({ failing: 1 }); // hourly now
    await recheck(at(75), there, [OURS]);
    await recheck(at(77), there, [OURS]);
    expect(await mail()).toEqual(['domain_active', 'domain_failing']);
    expect((await read()).status).toBe('ACTIVE');
    await recheck(at(79), there, [OURS, domain]);
    expect(await read()).toMatchObject({ failingSince: null, lastError: null, failureNotifiedAt: null });
  });

  it('does not accuse a domain when this server cannot reach its own tracker either', async () => {
    expect(await recheck(at(110), there, [])).toMatchObject({ checked: 1, failing: 0 });
    expect(await recheck(at(140), gone, [])).toMatchObject({ checked: 1, failing: 1 });
  });
});

describe('backups on System health (step 5.4)', () => {
  type Archiver = { mode: string; archived: Date | null; failed: Date | null };
  /** The database answering what its archiver did, and the backup service's row */
  const withBackups = (archiver: Archiver | null, backup: Partial<Beat> | null) => {
    const beats = [
      ...healthy(),
      ...(backup ? [row({ kind: 'JOB', name: 'backup', everySeconds: 86_400, ...backup })] : []),
    ];
    const db = withRows('systemHeartbeat', beats);
    return new Proxy(db, {
      get(target, key) {
        if (key === '$queryRaw')
          return (sql: TemplateStringsArray, ...values: unknown[]) =>
            sql.join('').includes('pg_stat_archiver')
              ? Promise.resolve(archiver ? [archiver] : [])
              : (target.$queryRaw as (...a: unknown[]) => unknown)(sql, ...values);
        return Reflect.get(target, key);
      },
    }) as PrismaClient;
  };
  const REAL = {
    NODE_ENV: 'production',
    SMTP_HOST: 'smtp.example.com',
    BETTER_AUTH_URL: 'https://partners.example.com',
  };
  const backups = async (db: PrismaClient, env: Record<string, string> = REAL) => {
    const h = await systemHealth(db, { now: NOW, env });
    return Object.fromEntries(
      h.items
        .filter((i) => i.group === 'backups')
        .map((i) => [i.key, { status: i.status, summary: i.summary }]),
    );
  };
  const copied = { lastOkAt: before(120), info: { size: '1.2G', away: true } };

  it('are not set up on a development computer or the tests of the images, and missing on a real install', async () => {
    const none = withBackups({ mode: 'off', archived: null, failed: null }, null);
    expect(await backups(none, { NODE_ENV: 'development' })).toEqual({
      'backup:changes': { status: 'off', summary: 'Not set up on this server' },
      'backup:full': { status: 'off', summary: 'Not set up on this server' },
    });
    expect(
      await backups(none, { NODE_ENV: 'production', BETTER_AUTH_URL: 'http://localhost:3100' }),
    ).toMatchObject({
      'backup:changes': { status: 'off' },
    });
    expect(await backups(none)).toEqual({
      'backup:changes': {
        status: 'down',
        summary:
          'The database does not copy its change log, so it can only go back to the last full copy (archive_mode is off)',
      },
      'backup:full': { status: 'down', summary: 'No full copy was ever made: start the backup service' },
    });
  });

  it('say when the change log was last copied, and when copying it fails', async () => {
    const ok = await backups(withBackups({ mode: 'on', archived: before(1), failed: null }, copied));
    expect(ok).toEqual({
      'backup:changes': { status: 'ok', summary: 'Copied up to 1 minute ago' },
      'backup:full': { status: 'ok', summary: 'Made 2 hours ago (1.2G), and copied away' },
    });
    const failing = await backups(
      withBackups({ mode: 'on', archived: before(30), failed: before(2) }, copied),
    );
    expect(failing['backup:changes']).toEqual({
      status: 'down',
      summary:
        'Copying the change log fails since 2 minutes ago: the database keeps it meanwhile, and its disk fills',
    });
    const late = await backups(withBackups({ mode: 'on', archived: before(20), failed: null }, copied));
    expect(late['backup:changes']).toMatchObject({
      status: 'warn',
      summary: 'Last part copied 20 minutes ago; it should be every minute',
    });
  });

  it('say when the nightly copy failed, is late, or stays on this server', async () => {
    const archiving = { mode: 'on', archived: before(1), failed: null };
    const failed = await backups(
      withBackups(archiving, {
        ...copied,
        failures: 1,
        lastErrorAt: before(10),
        lastError: 'pg_basebackup: could not connect',
      }),
    );
    expect(failed['backup:full']).toEqual({
      status: 'down',
      summary: 'The last copy failed: pg_basebackup: could not connect',
    });
    const late = await backups(withBackups(archiving, { ...copied, lastOkAt: before(27 * 60) }));
    expect(late['backup:full']).toEqual({
      status: 'warn',
      summary: 'Last full copy 27 hours ago; it should be every night',
    });
    const here = await backups(
      withBackups(archiving, { lastOkAt: before(60), info: { size: '1G', away: false } }),
    );
    expect(here['backup:full']).toEqual({
      status: 'warn',
      summary: 'Made 1 hour ago, but only on this server: set BACKUP_COPY_COMMAND',
    });
  });

  it('with a database provider that keeps the database, watch only the copy of the files', async () => {
    const managed = await backups(withBackups(null, copied), { ...REAL, DATABASE_BACKUPS: 'managed' });
    expect(Object.keys(managed)).toEqual(['backup:full']);
    expect(
      (
        await systemHealth(withBackups(null, copied), {
          now: NOW,
          env: { ...REAL, DATABASE_BACKUPS: 'managed' },
        })
      ).items.find((i) => i.key === 'backup:full')?.label,
    ).toBe('Backups: the documents and creatives');
  });
});
