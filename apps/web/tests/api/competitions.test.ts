/**
 * Step 4.4 against the running app (SPEC GAM-2, PRT-15): the competition screens' API. Everything
 * is editable; after publishing, a change of the deal needs a reason partners can read; nobody sees
 * another partner's name or points unless staff allow it; prizes need an approval, by a second
 * person when that is on, for exactly the ranking they looked at.
 * Competitions here only take this file's own partners, so nobody else in the database is in one.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';
import { waitForEmail } from '../helpers/mailpit';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
const run = randomBytes(3).toString('hex');
const source = `cmpa_${run}`;
let admin: Staff;
let second: Staff;
let analyst: Staff;
let p: Awaited<ReturnType<typeof createTestUser>>;
let q: Awaited<ReturnType<typeof createTestUser>>;
const portal = new TestClient();
const other = new TestClient();
const made: string[] = [];
let n = 0;

const code = (x: typeof p) => x.affiliate?.referralCode as string;
const idOf = (x: typeof p) => x.affiliate?.id as string;
const url = (id: string, rest = '') => `/api/admin/competitions/${id}${rest}`;
const DAY = 86_400_000;
const day = (d: number) => new Date(Date.now() + d * DAY).toISOString().slice(0, 10);
const KEYS = [
  'name',
  'names',
  'description',
  'descriptions',
  'terms',
  'termsTexts',
  'startDay',
  'endDay',
  'timeZone',
  'join',
  'partnerGroupIds',
  'countries',
  'showNames',
  'showPoints',
  'placesShown',
  'notify',
  'repeat',
  'repeatPublish',
  'repeatAheadDays',
  'repeatUntil',
  'rules',
];

/** A competition as the form sends it */
const docOf = (c: any, change: Record<string, unknown> = {}): Record<string, any> => ({
  ...Object.fromEntries(KEYS.map((k) => [k, c[k]])),
  affiliates: c.affiliates.map((a: any) => a.referralCode),
  excluded: c.excluded.map((a: any) => a.referralCode),
  ...change,
});
const withRules = (c: any, rules: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  docOf(c, { rules: { ...c.rules, ...rules }, ...more });
const put = (id: string, json: unknown, who = admin) => who.client.request(url(id), { method: 'PUT', json });
const act = (id: string, json: unknown, who = admin) => who.client.request(url(id, '/actions'), { json });
const get = async (id: string) => (await admin.client.request(url(id))).body.competition;
async function create(json: Record<string, unknown> = {}) {
  const r = await admin.client.request('/api/admin/competitions', { json });
  expect(r.status).toBe(201);
  made.push(r.body.competition.id);
  return r.body.competition;
}
const score = [{ kpi: 'purchases', points: '1', per: 1 }];
/** A running one for this file's partners: three days ago to in five days, a point a sale */
async function running(change: Record<string, unknown> = {}, rules: Record<string, unknown> = {}) {
  const c = await create();
  const saved = await put(
    c.id,
    withRules(
      c,
      { score, ...rules },
      {
        name: `Cup ${run}`,
        startDay: day(-3),
        endDay: day(5),
        timeZone: 'UTC',
        affiliates: [code(p), code(q)],
        ...change,
      },
    ),
  );
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const r = await act(c.id, { action: 'publish' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.competition.state).toBe('RUNNING');
  return r.body.competition;
}
/** Moves the clock: the last day was yesterday */
async function finish(id: string) {
  await prisma.competition.update({
    where: { id },
    data: { endDay: day(-1), endsAt: new Date(`${day(0)}T00:00:00Z`) },
  });
  return (await act(id, { action: 'refresh' })).body.competition;
}
const entries = async (id: string, who = admin) =>
  (await who.client.request(url(id, '/entries'))).body.entries as any[];
const entryOf = async (id: string, x: typeof p) =>
  (await entries(id)).find((e) => e.partner.id === idOf(x)) as any;
const mine = async (id: string, who = portal) =>
  (await who.request(`/api/affiliate/competitions/${id}`)).body.competition;

async function sale(who: typeof p, at = new Date(Date.now() - 2 * DAY)) {
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${run}-${++n}`, country: 'GB' };
  for (const type of ['SIGNUP', 'PURCHASE'] as const)
    await ingestEvent(
      prisma,
      {
        type,
        externalId: `${type}-${run}-${n}`,
        occurredAt: at,
        trader,
        attribution: { referralCode: code(who) },
        ...(type === 'PURCHASE' && { amountCents: 10_000, currency: 'USD' }),
        raw: {},
      } as never,
      ctx,
      { now: new Date(at.getTime() + 60_000) },
    );
}

beforeAll(async () => {
  [admin, second, analyst] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('super_admin'),
    signInStaff('analyst'),
  ]);
  [p, q] = await Promise.all([
    createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' }),
    createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' }),
  ]);
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: false } });
  await sale(p);
  await sale(p);
  await sale(q);
  await portal.signIn(p.email, p.password);
  await other.signIn(q.email, q.password);
});

afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: false } });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { competitionId: { in: made } } });
  await prisma.competition.deleteMany({ where: { id: { in: made } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
  await prisma.$disconnect();
});

describe('a draft', () => {
  it('starts as an example for next month, for staff who manage plans, and can be deleted', async () => {
    const c = await create();
    expect(c).toMatchObject({ state: 'DRAFT', number: 1, latest: true });
    expect(c.startDay.slice(8)).toBe('01');
    expect((await analyst.client.request('/api/admin/competitions', { json: {} })).status).toBe(403);
    expect((await put(c.id, docOf(c), analyst)).status).toBe(403);
    expect((await act(c.id, { action: 'publish' }, analyst)).status).toBe(403);
    expect((await portal.request('/api/admin/competitions')).status).toBe(403);
    expect((await portal.request(`/api/affiliate/competitions/${c.id}`)).status).toBe(404);
    expect((await admin.client.request(url(c.id), { method: 'DELETE' })).status).toBe(200);
    expect((await admin.client.request(url(c.id))).status).toBe(404);
  });

  it('takes every setting and says what is wrong', async () => {
    const c = await create();
    const doc = docOf(c, {
      name: 'Winter {year}',
      names: { es: 'Invierno {year}', xx: 'ignored' },
      description: 'Sell.',
      descriptions: { es: 'Vende.' },
      terms: 'Be fair.',
      termsTexts: { es: 'Juega limpio.' },
      startDay: day(10),
      endDay: day(20),
      timeZone: 'Asia/Dubai',
      join: 'SELF',
      affiliates: [code(p)],
      excluded: [code(q)],
      countries: ['gb'],
      showNames: true,
      showPoints: true,
      placesShown: 7,
      notify: false,
      repeat: 'QUARTERLY',
      repeatPublish: false,
      repeatAheadDays: 12,
      repeatUntil: day(400),
      rules: {
        score: [
          { kpi: 'netRevenueCents', points: '0.5', per: 5_000 },
          { kpi: 'refunds', points: '-3', per: 1 },
        ],
        tie: 'KPI',
        tieKpi: 'purchases',
        minPoints: 250,
        countFrom: 'JOINED',
        prizes: [
          { id: 'a', from: 1, to: 1, cents: 12_300, text: 'A trip', texts: { es: 'Un viaje' } },
          { id: 'b', from: 2, to: 9, cents: null, text: 'A shirt', texts: {} },
        ],
        holdDays: 3,
        mastersShare: true,
      },
    });
    const r = await put(c.id, doc);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const back = docOf(await get(c.id));
    expect(back).toEqual({ ...doc, names: { es: 'Invierno {year}' }, countries: ['GB'] });

    const bad = async (json: unknown, text: RegExp) => {
      const x = await put(c.id, json);
      expect(x.status, JSON.stringify(x.body)).toBe(400);
      expect(x.body.error).toMatch(text);
    };
    const rules = back.rules;
    const of = (kpi: string) => ({ ...back, rules: { ...rules, score: [{ kpi, points: '1', per: 1 }] } });
    await bad(of('earnedCents'), /cannot depend on commission/);
    await bad(of('noSuchKpi'), /no KPI “noSuchKpi”/);
    await bad({ ...back, endDay: day(1) }, /last day is before/);
    await bad({ ...back, timeZone: 'Mars/Base' }, /time zone/);
    await bad({ ...back, affiliates: ['NOBODY-HERE'] }, /NOBODY-HERE/);
    const two = { ...rules.prizes[0], id: 'z', from: 1, to: 3 };
    await bad({ ...back, rules: { ...rules, prizes: [...rules.prizes, two] } }, /Two prizes cover/);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'competition.update', objectId: c.id, actorId: admin.user.id },
    });
    expect((audit.payload as any).changes.name).toEqual({
      from: '{month} competition',
      to: 'Winter {year}',
    });
  });

  it('takes a picture and shares it with a copy until neither uses it', async () => {
    const c = await create();
    const send = (bytes: Uint8Array<ArrayBuffer>) => {
      const form = new FormData();
      form.set('file', new File([bytes], 'x.png', { type: 'image/png' }));
      return admin.client.request(url(c.id, '/picture'), { method: 'PUT', form });
    };
    const fake = await send(new TextEncoder().encode('<svg onload="x"/>'));
    expect(fake.status).toBe(400);
    expect(fake.body.error).not.toBe('Pick a picture');
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const r = await send(new Uint8Array(png));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const copy = await create({ copyOf: c.id });
    expect(copy.name).toBe('{month} competition (copy)');
    expect((await admin.client.request(url(c.id, '/picture'), { method: 'DELETE' })).body.picture).toBeNull();
    const status = async (u: string) => (await new TestClient().request(u)).status;
    expect(await status(copy.picture)).toBe(200);
    expect(await status(`/cr/${c.id}`)).toBe(404);
  });

  it('previews what is in the form over past days, and writes nothing', async () => {
    const c = await create();
    const doc = withRules(c, { score }, { affiliates: [code(p), code(q)] });
    const ask = (json: unknown) => admin.client.request(url(c.id, '/preview'), { json });
    const r = await ask({ doc, from: day(-5), to: day(0) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ partners: 2, ranked: 2, cents: 75_000 });
    expect(r.body.rows.map((x: any) => [x.partner.id, x.points / 100, x.place])).toEqual([
      [idOf(p), 2, 1],
      [idOf(q), 1, 2],
    ]);
    expect(await prisma.competitionEntry.count({ where: { competitionId: c.id } })).toBe(0);
    expect((await ask({ doc, from: day(0), to: day(-5) })).status).toBe(400);
  });
});

describe('a running competition', () => {
  let c: any;
  it('is told to its partners and shows nicknames, never names or points, unless staff allow it', async () => {
    const since = new Date();
    expect((await portal.request('/api/affiliate/competitions?brief=1')).body).toEqual({ any: false });
    c = await running({ names: { es: `Copa ${run}` } });
    expect((await portal.request('/api/affiliate/competitions?brief=1')).body).toEqual({ any: true });
    await expect
      .poll(() => prisma.emailMessage.count({ where: { userId: p.user.id, kind: 'competition_open' } }))
      .toBe(1);
    const mail = await waitForEmail(p.email, since).catch(() => null);
    // Sent only while the worker runs; queued either way
    if (mail) expect(mail.Subject).toBeTruthy();

    const named = await other.request('/api/affiliate/competitions', {
      method: 'PUT',
      json: { nickname: `  Fox   ${run} ` },
    });
    expect(named.body).toEqual({ nickname: `Fox ${run}` });
    const taken = await portal.request('/api/affiliate/competitions', {
      method: 'PUT',
      json: { nickname: `fOX ${run}` },
    });
    expect(taken.status).toBe(409);
    for (const nickname of ['x', 'win at shop.com', '<b>me</b>'])
      expect(
        (await portal.request('/api/affiliate/competitions', { method: 'PUT', json: { nickname } })).status,
      ).toBe(400);

    const seen = await mine(c.id);
    expect(seen.me).toMatchObject({ status: 'JOINED', place: 1, points: 200 });
    expect(seen.board.map((b: any) => [b.me, b.name, b.points])).toEqual([
      [true, null, 200],
      [false, `Fox ${run}`, null],
    ]);
    const raw = JSON.stringify(seen);
    for (const secret of [q.user.name, q.email, code(q), idOf(q)]) expect(raw).not.toContain(secret);
    // Staff's own notes and the audience are not in it either
    expect(raw).not.toMatch(/affiliateIds|mastersShare|createdBy/);

    expect((await put(c.id, docOf(await get(c.id), { showNames: true, showPoints: true }))).status).toBe(200);
    expect((await mine(c.id)).board[1]).toMatchObject({ name: q.user.name, points: 100 });
    expect((await put(c.id, docOf(await get(c.id), { placesShown: 0 }))).status).toBe(200);
    expect((await mine(c.id)).board).toEqual([]);
  });

  it('changes its deal only with a reason, which partners read next to the old rules', async () => {
    const now = await get(c.id);
    const better = withRules(now, { score: [{ kpi: 'purchases', points: '3', per: 1 }] });
    const refused = await put(c.id, better);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/give a reason/);
    const r = await put(c.id, { ...better, reason: 'More points', reasons: { es: 'Más puntos' } });
    expect(r.body.parts).toEqual(['SCORING']);
    expect(await mine(c.id)).toMatchObject({
      me: { points: 600 },
      changes: [
        {
          reason: 'More points',
          reasons: { es: 'Más puntos' },
          parts: ['SCORING'],
          before: { score: [{ key: 'purchases', points: '1' }] },
        },
      ],
    });
    expect(
      await prisma.emailMessage.count({ where: { userId: p.user.id, kind: 'competition_changed' } }),
    ).toBe(1);
    const started = await put(c.id, docOf(await get(c.id), { startDay: day(-1) }));
    expect(started.body.error).toMatch(/first day stays/);
    expect((await admin.client.request(url(c.id), { method: 'DELETE' })).status).toBe(409);
  });

  it('takes points off and disqualifies with a reason, only for partners staff can see', async () => {
    const e = await entryOf(c.id, p);
    const on = (json: unknown, who = admin) => who.client.request(url(c.id, `/entries/${e.id}`), { json });
    expect((await on({ action: 'penalty', points: 450, reason: ' ' })).status).toBe(400);
    expect((await on({ action: 'penalty', points: 450, reason: 'Own buys' }, analyst)).status).toBe(403);
    const scoped = await signInStaff('super_admin');
    await prisma.user.update({ where: { id: scoped.user.id }, data: { dataScope: 'ASSIGNED' } });
    expect(await entries(c.id, scoped)).toEqual([]);
    expect([403, 404]).toContain((await on({ action: 'reinstate' }, scoped)).status);
    expect((await scoped.client.request(url(c.id, '/approve'), { json: { key: 'x' } })).body.error).toMatch(
      /every partner/,
    );

    expect((await on({ action: 'penalty', points: 450, reason: 'Own buys' })).status).toBe(200);
    expect(await mine(c.id)).toMatchObject({
      me: { points: 150, place: 2 },
      mine: { earned: 600, penalties: [{ points: 450, reason: 'Own buys' }] },
    });
    // Others do not read about it
    expect(JSON.stringify(await mine(c.id, other))).not.toContain('Own buys');
    const penaltyId = (await entryOf(c.id, p)).penalties[0].id;
    const wrong = await entryOf(c.id, q);
    expect(
      (
        await admin.client.request(url(c.id, `/entries/${wrong.id}`), {
          json: { action: 'remove_penalty', penaltyId },
        })
      ).status,
    ).toBe(404);
    expect((await on({ action: 'remove_penalty', penaltyId })).status).toBe(200);

    expect((await on({ action: 'disqualify', reason: 'Fake accounts' })).status).toBe(200);
    expect(await mine(c.id)).toMatchObject({
      me: { status: 'DISQUALIFIED', place: null },
      mine: { reason: 'Fake accounts' },
    });
    const back = await portal.request(`/api/affiliate/competitions/${c.id}`, { json: { action: 'join' } });
    expect(back.status).toBe(409);
    expect((await on({ action: 'reinstate' })).status).toBe(200);
    expect((await mine(c.id)).me.place).toBe(1);
    // Staff take an unsuitable nickname away
    const f = await entryOf(c.id, q);
    const gone = await admin.client.request(url(c.id, `/entries/${f.id}`), {
      json: { action: 'nickname', nickname: null },
    });
    expect(gone.status).toBe(200);
    expect((await other.request('/api/affiliate/competitions')).body.nickname).toBeNull();
  });

  it('names the KPIs a competition uses where staff would switch them off', async () => {
    const { plansUsingKpi } = await import('@/lib/kpi-dictionary');
    expect(await plansUsingKpi(prisma, 'purchases')).toContain(`competition Cup ${run}`);
  });

  it('pays the approved ranking once, and only that one', async () => {
    const approve = (json: unknown, who = admin) => who.client.request(url(c.id, '/approve'), { json });
    expect((await approve({ key: (await get(c.id)).rankingKey })).status).toBe(409); // still running
    const over = await finish(c.id);
    expect(over).toMatchObject({ state: 'REVIEW', ranked: 2, prizeCents: 75_000 });
    expect((await put(c.id, withRules(over, { holdDays: 1 }, { reason: 'x' }))).status).toBe(409);
    expect((await approve({ key: over.rankingKey }, analyst)).status).toBe(403);
    await sale(q);
    await sale(q);
    const stale = await approve({ key: over.rankingKey });
    expect(stale.status).toBe(409);
    const fresh = await get(c.id);
    const both = await Promise.all([
      approve({ key: fresh.rankingKey, note: 'ok' }),
      approve({ key: fresh.rankingKey }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const paid = await prisma.commission.findMany({
      where: { competitionId: c.id },
      orderBy: { amountCents: 'desc' },
    });
    expect(paid.map((x) => [x.affiliateId, x.amountCents])).toEqual([
      [idOf(q), 50_000],
      [idOf(p), 25_000],
    ]);
    expect((await get(c.id)).state).toBe('FINISHED');
    const checked = await analyst.client.request(url(c.id, '/check'), { method: 'POST' });
    expect(checked.body).toEqual({ checked: 2, different: 0, differences: [] });
    expect(await mine(c.id)).toMatchObject({ me: { place: 2, prizeCents: 25_000 }, mine: { paid: {} } });
    const shown = await admin.client.request(`/api/admin/affiliates/${idOf(p)}/competitions`);
    expect(shown.body.competitions[0]).toMatchObject({ id: c.id, place: 2, state: 'FINISHED' });
    expect(await prisma.auditLog.count({ where: { action: 'competition.approve', objectId: c.id } })).toBe(1);
  });
});

describe('a second person, invitations and cancelling', () => {
  it('asks a second person for the prizes when plan changes need one', async () => {
    const c = await running({ notify: false });
    const over = await finish(c.id);
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: true } });
    const approve = (who: Staff) =>
      who.client.request(url(c.id, '/approve'), { json: { key: over.rankingKey } });
    expect((await approve(admin)).body).toMatchObject({ result: 'waiting' });
    expect((await approve(admin)).status).toBe(403);
    expect((await approve(second)).body).toMatchObject({ result: 'approved', commissions: 2 });
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: false } });
  });

  it('shows an invitation only to who is invited, and tells them when it is cancelled', async () => {
    const c = await create();
    const doc = withRules(c, { score }, { join: 'INVITE', startDay: day(-1), endDay: day(5) });
    expect((await put(c.id, doc)).status).toBe(200);
    expect((await act(c.id, { action: 'publish' })).body.error).toMatch(/Invite at least one/);
    const invite = () => admin.client.request(url(c.id, '/entries'), { json: { partners: [code(p)] } });
    expect((await invite()).body).toEqual({ added: 1 });
    expect((await invite()).body).toEqual({ added: 0 });
    expect((await act(c.id, { action: 'publish' })).status).toBe(200);
    expect((await mine(c.id)).me.status).toBe('INVITED');
    expect((await other.request(`/api/affiliate/competitions/${c.id}`)).status).toBe(404);
    const tryJoin = await other.request(`/api/affiliate/competitions/${c.id}`, { json: { action: 'join' } });
    expect(tryJoin.status).toBe(404);
    const yes = await portal.request(`/api/affiliate/competitions/${c.id}`, { json: { action: 'join' } });
    expect(yes.body.competition.me.status).toBe('JOINED');

    expect((await act(c.id, { action: 'cancel', reason: '' })).status).toBe(400);
    const r = await act(c.id, { action: 'cancel', reason: 'Not enough partners' });
    expect(r.body.competition.state).toBe('CANCELLED');
    expect(await mine(c.id)).toMatchObject({ state: 'CANCELLED', cancelReason: 'Not enough partners' });
    expect(
      await prisma.emailMessage.count({ where: { userId: p.user.id, kind: 'competition_cancelled' } }),
    ).toBe(1);
    expect((await act(c.id, { action: 'cancel', reason: 'again' })).status).toBe(409);
  });
});

// Only with the real worker running (WITH_WORKER=1), which works competitions out when it starts and
// every TIER_SETTLEMENT_MINUTES: start the worker after this test, on its own: -t "real worker"
describe.runIf(process.env.WITH_WORKER === '1')('with the real worker running', () => {
  it('a round ends, staff are asked, and the next round opens', { timeout: 420_000 }, async () => {
    const since = new Date();
    const c = await running({ repeat: 'WEEKLY', repeatAheadDays: 30 });
    await prisma.competition.update({
      where: { id: c.id },
      data: { endDay: day(-1), endsAt: new Date(`${day(0)}T00:00:00Z`) },
    });
    // Wait for the worker's own change: the shown state is REVIEW as soon as the end has passed,
    // and the next round may exist already (rounds are made ahead), before the worker settles it
    await expect
      .poll(
        async () =>
          (await prisma.competition.findUniqueOrThrow({ where: { id: c.id } })).status === 'REVIEW' &&
          (await get(c.id)).latest === false,
        {
          timeout: 400_000,
          interval: 1_000,
        },
      )
      .toBe(true);
    const row = await prisma.competition.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.status).toBe('REVIEW');
    const next = await prisma.competition.findMany({
      where: { seriesId: row.seriesId, number: { gt: 1 } },
      orderBy: { number: 'asc' },
    });
    made.push(...next.map((x) => x.id));
    expect(next[0]).toMatchObject({ number: 2, status: 'OPEN', startDay: day(4) });
    await expect
      .poll(
        () =>
          prisma.emailMessage.count({
            where: { userId: p.user.id, kind: 'competition_open', status: 'SENT', createdAt: { gt: since } },
          }),
        { timeout: 60_000, interval: 1_000 },
      )
      .toBeGreaterThanOrEqual(1);
  });
});
