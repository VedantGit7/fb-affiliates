/**
 * Lead distribution and lead reports (P4 step 4.13, LEAD-3, LEAD-5) against the real database and
 * real advertiser servers on this machine. "Done when the simulator and the real decision agree in
 * every tested case": before each lead is sent, the simulator says where it will go; then the
 * worker sends it, advertisers take it or turn it down, and every decision must match.
 *
 * The tests run on a clock in 2031, so the worker running beside them never picks their leads up
 * and their "today" holds only their own leads.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { markCompliant } from '@fb/engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applyLeadStatus,
  deliverDueLeads,
  leadReport,
  sendLeadAgain,
  simulateRoute,
  takeLeadOnce,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const users: string[] = [];
const advertisers: string[] = [];
const offers: string[] = [];
const distributions: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
// Wednesday 5 March 2031, 10:00 UTC (11:00 in Madrid)
const T = new Date('2031-03-05T10:00:00Z');
const at = (min: number) => new Date(T.getTime() + min * 60_000);

// ─── Advertisers' servers: one server, one path per advertiser ───────

type Mode = 'ok' | 'reject' | 'fail';
const modes = new Map<string, Mode>();
const calls: { name: string; key: string }[] = [];
let server: Server;
let base = '';

function startServer() {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const name = String(req.url).split('/')[2] ?? '';
      calls.push({ name, key: String(req.headers['idempotency-key'] ?? '') });
      const mode = modes.get(name) ?? 'ok';
      if (mode === 'reject')
        return res.writeHead(400, { 'content-type': 'application/json' }).end('{"reason":"not for us"}');
      if (mode === 'fail') return res.writeHead(503).end('busy');
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ status: 'accepted', data: { id: `${name}-${calls.length}` } }));
    });
  });
  return new Promise<void>((ok) =>
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      ok();
    }),
  );
}

// ─── Data ──────────────────────────────────────────────────────────

let consentVersion = 0;
const consentIds: string[] = [];
let settingsBefore: Prisma.LeadSettingsGetPayload<object> | null = null;
// The brand's statuses: "ftd" means a sale
const STATUSES = [
  { key: 'new', label: { en: 'New' }, kind: 'open' },
  { key: 'ftd', label: { en: 'Deposited' }, kind: 'converted' },
];

async function partner() {
  const user = await prisma.user.create({
    data: {
      email: `dist.${run}.${++n}@fb.test`,
      name: `Dist test ${n}`,
      role: 'AFFILIATE',
      status: 'ACTIVE',
    },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: 'ACTIVE',
      userId: user.id,
      referralCode: `LD${randomBytes(4).toString('hex').toUpperCase()}`,
    },
  });
  await markCompliant(prisma, a.id);
  return a;
}

async function offer(name: string, data: Partial<Prisma.LeadProductUncheckedCreateInput> = {}) {
  const a = await prisma.advertiser.create({ data: { name: uid(`Adv ${name}`), status: 'active' } });
  advertisers.push(a.id);
  const o = await prisma.offer.create({
    data: { advertiserId: a.id, name: uid(`Offer ${name}`), status: 'ACTIVE', joining: 'OPEN' },
  });
  offers.push(o.id);
  await prisma.leadProduct.create({
    data: {
      brandId: DEFAULT_BRAND_ID,
      offerId: o.id,
      enabled: true,
      forward: true,
      url: `${base}/adv/${name}`,
      answer: { okPath: 'status', okValues: ['accepted'], idPath: 'data.id', reasonPath: 'reason' },
      retries: { attempts: 2, minutes: [1] },
      timeoutSeconds: 2,
      duplicate: { match: 'off', days: 30, across: 'offer' },
      statusMap: [{ theirs: 'deposit', ours: 'ftd' }],
      ...data,
    },
  });
  return o;
}

type RouteIn = Partial<Omit<Prisma.LeadRouteUncheckedCreateInput, 'distributionId'>> & {
  targetOfferId: string;
};
async function distribution(
  routes: RouteIn[],
  data: Partial<Prisma.LeadDistributionUncheckedCreateInput> = {},
) {
  const d = await prisma.leadDistribution.create({
    data: { brandId: DEFAULT_BRAND_ID, name: uid('Dist'), ...data },
  });
  distributions.push(d.id);
  const ids: string[] = [];
  for (const [i, r] of routes.entries()) {
    const x = await prisma.leadRoute.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        distributionId: d.id,
        position: i,
        ...r,
      } as Prisma.LeadRouteUncheckedCreateInput,
    });
    ids.push(x.id);
  }
  // The offer partners send to: it routes by the distribution, and forwards nothing itself
  const entry = await offer(`entry${n}`, { forward: false, url: null, distributionId: d.id });
  return { d, ids, entry };
}

let seq = 0;
async function take(
  affiliateId: string,
  offerId: string,
  over: Record<string, unknown> = {},
  when = T,
  language = 'en',
) {
  seq++;
  const r = await takeLeadOnce(prisma, {
    brandId: DEFAULT_BRAND_ID,
    affiliateId,
    offerId,
    now: when,
    lead: {
      fields: {
        first_name: 'Ana',
        last_name: `Ruiz ${seq}`,
        email: `dist.${run}.${seq}@example.com`,
        phone: `+3462${String(1_000_000 + seq).slice(-7)}`,
        country: 'ES',
        ...over,
      },
      consent: { given: true, at: new Date(when.getTime() - 60_000).toISOString(), version: consentVersion },
      language,
    },
  });
  return r;
}
const idOf = (r: Awaited<ReturnType<typeof take>>) => {
  if (!r.taken) throw new Error(`not taken: ${JSON.stringify(r)}`);
  return r.lead.id;
};
const send = (when = T, offerIds = offers) =>
  deliverDueLeads(prisma, { now: when, offerIds, allowPrivateNetworks: true });
const lead = (id: string) =>
  prisma.lead.findUniqueOrThrow({
    where: { id },
    include: {
      routings: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      tries: { orderBy: { number: 'asc' } },
    },
  });
const routeOf = (ids: string[], names: string[]) => (id: string | null | undefined) =>
  id ? names[ids.indexOf(id)] : null;

beforeAll(async () => {
  await startServer();
  settingsBefore = await prisma.leadSettings.findUnique({ where: { brandId: DEFAULT_BRAND_ID } });
  const last = await prisma.leadConsentText.findFirst({
    where: { brandId: DEFAULT_BRAND_ID },
    orderBy: { version: 'desc' },
  });
  consentVersion = (last?.version ?? 0) + 1;
  const c = await prisma.leadConsentText.create({
    data: { brandId: DEFAULT_BRAND_ID, version: consentVersion, texts: { en: 'I agree.', es: 'Acepto.' } },
  });
  consentIds.push(c.id);
  await prisma.leadSettings.upsert({
    where: { brandId: DEFAULT_BRAND_ID },
    create: { brandId: DEFAULT_BRAND_ID, retentionDays: 90, consentMaxAgeHours: 24, statuses: STATUSES },
    update: { retentionDays: 90, consentMaxAgeHours: 24, statuses: STATUSES },
  });
});
beforeEach(() => {
  modes.clear();
  calls.length = 0;
});

afterAll(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  await prisma.lead.deleteMany({ where: { offerId: { in: offers } } });
  await prisma.leadProduct.updateMany({ where: { offerId: { in: offers } }, data: { distributionId: null } });
  await prisma.leadDistribution.deleteMany({ where: { id: { in: distributions } } });
  await prisma.leadProduct.deleteMany({ where: { offerId: { in: offers } } });
  await prisma.offer.deleteMany({ where: { id: { in: offers } } });
  await prisma.advertiser.deleteMany({ where: { id: { in: advertisers } } });
  await prisma.leadConsentText.deleteMany({ where: { id: { in: consentIds } } });
  if (settingsBefore) {
    const { id: _id, brandId: _b, ...rest } = settingsBefore;
    await prisma.leadSettings.update({
      where: { brandId: DEFAULT_BRAND_ID },
      data: rest as Prisma.LeadSettingsUncheckedUpdateInput,
    });
  } else await prisma.leadSettings.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('the simulator and the real decision agree (LEAD-3)', () => {
  it('in every case: priority, weight, country, caps, hours, turned down, waiting and nobody', async () => {
    const a = await partner();
    const A = await offer('a');
    const B = await offer('b');
    // C keeps office hours in Madrid: 09:00 to 18:00 on weekdays
    const C = await offer('c', {
      schedule: { mode: 'business', timeZone: 'Europe/Madrid', windows: [] },
    });
    const D = await offer('d');
    const names = ['A', 'B', 'C', 'D'];
    const { d, ids, entry } = await distribution(
      [
        { targetOfferId: A.id, priority: 1, weight: 2, countries: ['ES'], dailyCap: 4 },
        { targetOfferId: B.id, priority: 1, weight: 1, countries: ['ES'] },
        { targetOfferId: C.id, priority: 2, weight: 1, countries: [] },
        { targetOfferId: D.id, priority: 3, weight: 1, countries: ['DE'] },
      ],
      { whenNobody: 'wait', waitHours: 24, refuseNoRoute: false },
    );
    const name = routeOf(ids, names);
    modes.set('b', 'reject'); // B turns every lead down

    // Each case: the lead's country and time, then where the simulator says it goes, step by step
    const cases: { country: string; when: Date }[] = [
      ...Array.from({ length: 6 }, () => ({ country: 'ES', when: T })),
      { country: 'DE', when: T },
      { country: 'FR', when: T },
      // 20:00 in Madrid: C is closed
      { country: 'FR', when: at(9 * 60) },
      { country: 'ES', when: at(9 * 60) },
    ];
    const seen: string[][] = [];
    for (const c of cases) {
      const sim = await simulateRoute(prisma, { distributionId: d.id, country: c.country, at: c.when });
      if (!sim) throw new Error('no distribution');
      const id = idOf(await take(a.id, entry.id, { country: c.country }, c.when));
      // Send until it settles (each turn-down sends it on to the next rule)
      for (let i = 0; i < 6; i++) await send(c.when);
      const l = await lead(id);
      // The simulator shows each step: where the lead goes, and where it goes next if that
      // advertiser turns it down. The worker's decisions are those steps, in order, rule by rule,
      // up to the advertiser that took it.
      const decisions = l.routings.filter((r) => ['chosen', 'waiting', 'nobody'].includes(r.outcome));
      const label = `${c.country} ${c.when.toISOString()}`;
      expect(decisions.length, label).toBeGreaterThan(0);
      expect(decisions.length, label).toBeLessThanOrEqual(sim.steps.length);
      for (const [i, real] of decisions.entries()) {
        const step = sim.steps[i] as (typeof sim.steps)[number];
        expect(real.outcome, label).toBe(
          step.result === 'chosen' ? 'chosen' : step.result === 'wait' ? 'waiting' : 'nobody',
        );
        expect(real.plan, label).toEqual(step.plan);
        // A step the simulator goes past is one whose advertiser turned the lead down
        if (i < decisions.length - 1)
          expect(l.routings.some((r) => r.outcome === 'rejected' && r.routeId === real.routeId)).toBe(true);
      }
      seen.push(l.routings.map((r) => `${r.outcome}:${name(r.routeId) ?? '-'}`));
      // And the lead ends where the step it stopped at says
      const stop = sim.steps[decisions.length - 1];
      if (stop?.result === 'chosen') {
        expect(l.state).toBe('SENT');
        expect(name(l.routeId)).toBe(name(stop.plan.chosen?.routeId));
      } else if (stop?.result === 'wait') {
        expect(decisions.length).toBe(sim.steps.length);
        expect(l.state).toBe('QUEUED');
        expect(l.nextAttemptAt?.toISOString()).toBe(stop.until);
      } else {
        expect(decisions.length).toBe(sim.steps.length);
        expect(l.state).toBe('UNPLACED');
      }
    }
    expect(seen).toEqual([
      // A has twice B's weight: A, A, then B's turn; B turns it down and it goes on to A
      ['chosen:A'],
      ['chosen:A'],
      ['chosen:B', 'rejected:B', 'chosen:A'],
      ['chosen:A'],
      // A's cap of 4 for today is full: B, turned down, then C (priority 2)
      ['chosen:B', 'rejected:B', 'chosen:C'],
      ['chosen:B', 'rejected:B', 'chosen:C'],
      // DE: not A or B; C first (priority 2), D is priority 3
      ['chosen:C'],
      ['chosen:C'],
      // After hours: C is closed, A is full for today, B turns it down: it waits for C to open
      ['waiting:-'],
      ['chosen:B', 'rejected:B', 'waiting:-'],
    ]);
    // Each advertiser got each lead once
    const keys = calls.map((x) => `${x.name}:${x.key}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a lead that cannot be sent to one advertiser goes on to the next; nobody left: kept for staff', async () => {
    const a = await partner();
    const A = await offer('fa');
    const B = await offer('fb');
    const { ids, entry, d } = await distribution(
      [
        { targetOfferId: A.id, priority: 1 },
        { targetOfferId: B.id, priority: 2 },
      ],
      { whenNobody: 'keep', texts: { nobody: { en: 'Nobody took it', es: 'Nadie lo tomó' } } },
    );
    const name = routeOf(ids, ['A', 'B']);
    modes.set('fa', 'fail'); // A answers 503 every time: out of tries, then on to B
    modes.set('fb', 'reject');
    const id = idOf(await take(a.id, entry.id, {}, T, 'es'));
    await send(T); // A, first try
    await send(at(1)); // A, second and last try: on to B
    await send(at(1)); // B turns it down
    await send(at(1)); // nobody left
    const l = await lead(id);
    expect(l.routings.map((r) => `${r.outcome}:${name(r.routeId) ?? '-'}`)).toEqual([
      'chosen:A',
      'failed:A',
      'chosen:B',
      'rejected:B',
      'nobody:-',
    ]);
    expect(l).toMatchObject({
      state: 'UNPLACED',
      lastError: 'Nadie lo tomó',
      routeId: null,
      targetOfferId: null,
    });
    expect(l.tries.map((t) => [t.outcome, t.targetOfferId])).toEqual([
      ['retry', A.id],
      ['failed', A.id],
      ['rejected', B.id],
    ]);

    // Staff add a rule and send it again: it goes to the new rule, not back to A or B
    const C = await offer('fc');
    const r3 = await prisma.leadRoute.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        distributionId: d.id,
        targetOfferId: C.id,
        priority: 3,
        position: 3,
      },
    });
    expect(await sendLeadAgain(prisma, id, at(2))).toBe(true);
    await send(at(2));
    const again = await lead(id);
    expect(again.state).toBe('SENT');
    expect(again.routeId).toBe(r3.id);
    expect(calls.filter((c) => c.name === 'fc')).toHaveLength(1);

    // The advertiser it went to posts statuses for its own offer; the entry offer's is not it
    expect(
      await applyLeadStatus(prisma, { offerId: C.id, leadId: id, theirs: 'deposit', now: at(3) }),
    ).toMatchObject({
      ok: true,
      status: 'ftd',
    });
    expect(await applyLeadStatus(prisma, { offerId: entry.id, leadId: id, theirs: 'deposit' })).toMatchObject(
      {
        ok: false,
        status: 404,
      },
    );
  });

  it('refuses at once a lead no rule takes, in the lead’s language, if the brand says so', async () => {
    const a = await partner();
    const A = await offer('ra');
    const { entry, d } = await distribution([{ targetOfferId: A.id, countries: ['ES'] }], {
      refuseNoRoute: true,
      texts: { no_route: { en: 'Not your country', es: 'No es tu país' } },
    });
    const r = await take(a.id, entry.id, { country: 'FR' }, T, 'es');
    expect(r).toMatchObject({
      taken: false,
      status: 422,
      reason: 'no_route',
      field: 'country',
      message: 'No es tu país',
    });
    expect(idOf(await take(a.id, entry.id, { country: 'ES' }))).toBeTruthy();
    // Turned off: the lead is taken and waits for staff instead
    await prisma.leadDistribution.update({
      where: { id: d.id },
      data: { refuseNoRoute: false, whenNobody: 'keep' },
    });
    const kept = idOf(await take(a.id, entry.id, { country: 'FR' }));
    await send(T);
    expect((await lead(kept)).state).toBe('UNPLACED');
  });

  it('two workers at once never fill a cap twice', async () => {
    const a = await partner();
    const A = await offer('ca');
    const B = await offer('cb');
    const { ids, entry } = await distribution([
      { targetOfferId: A.id, priority: 1, dailyCap: 3 },
      { targetOfferId: B.id, priority: 2 },
    ]);
    const leads: string[] = [];
    for (let i = 0; i < 8; i++) leads.push(idOf(await take(a.id, entry.id)));
    await Promise.all([send(T), send(T), send(T)]);
    const all = await prisma.lead.findMany({ where: { id: { in: leads } } });
    expect(all.every((l) => l.state === 'SENT')).toBe(true);
    expect(all.filter((l) => l.routeId === ids[0])).toHaveLength(3);
    expect(all.filter((l) => l.routeId === ids[1])).toHaveLength(5);
    // The next day A takes leads again
    const next = idOf(await take(a.id, entry.id, {}, at(24 * 60)));
    await send(at(24 * 60));
    expect((await lead(next)).routeId).toBe(ids[0]);
  });
});

describe('lead reports (LEAD-5)', () => {
  it('counts per partner, offer and advertiser: accepted, refused, duplicates, sent, moved on, sales', async () => {
    const p1 = await partner();
    const p2 = await partner();
    const A = await offer('pa');
    const B = await offer('pb');
    const { entry } = await distribution(
      [
        { targetOfferId: A.id, priority: 1, countries: ['ES'] },
        { targetOfferId: B.id, priority: 2 },
      ],
      { refuseNoRoute: false },
    );
    await prisma.leadProduct.update({
      where: { offerId: entry.id },
      data: { duplicate: { match: 'email', days: 30, across: 'offer' } },
    });
    const when = at(2 * 24 * 60); // a day of its own
    modes.set('pa', 'reject');
    const l1 = idOf(await take(p1.id, entry.id, { email: `r1.${run}@example.com` }, when));
    expect((await take(p1.id, entry.id, { email: `r1.${run}@example.com` }, when)).taken).toBe(false); // duplicate
    idOf(await take(p1.id, entry.id, { country: 'DE' }, when));
    idOf(await take(p2.id, entry.id, {}, when));
    expect((await take(p2.id, entry.id, { phone: '12' }, when)).taken).toBe(false); // refused
    await send(when);
    await send(when);
    // The brand's "a sale" statuses count as sales
    await applyLeadStatus(prisma, { offerId: B.id, leadId: l1, theirs: 'deposit', now: when });
    const range = { brandId: DEFAULT_BRAND_ID, from: when, to: at(3 * 24 * 60), offerIds: [entry.id] };
    const byPartner = await leadReport(prisma, { ...range, by: 'partner' });
    expect(byPartner.find((r) => r.key === p1.id)).toMatchObject({
      received: 3,
      accepted: 2,
      refused: 1,
      duplicates: 1,
      sent: 2,
      movedOn: 1,
      sales: 1,
    });
    expect(byPartner.find((r) => r.key === p2.id)).toMatchObject({
      received: 2,
      accepted: 1,
      refused: 1,
      sent: 1,
      sales: 0,
    });
    const byAdvertiser = await leadReport(prisma, { ...range, by: 'advertiser' });
    const advA = await prisma.offer.findUniqueOrThrow({ where: { id: A.id } });
    const advB = await prisma.offer.findUniqueOrThrow({ where: { id: B.id } });
    // A turned down both ES leads (moved on to B); B got all three and one became a sale
    expect(byAdvertiser.find((r) => r.key === advA.advertiserId)).toMatchObject({ sent: 0, movedOn: 2 });
    expect(byAdvertiser.find((r) => r.key === advB.advertiserId)).toMatchObject({
      sent: 3,
      sales: 1,
      movedOn: 0,
    });
    const byOffer = await leadReport(prisma, { ...range, by: 'offer' });
    expect(byOffer).toEqual([
      expect.objectContaining({ key: entry.id, received: 5, accepted: 3, sent: 3, movedOn: 2 }),
    ]);
    // A partner sees only their own
    const mine = await leadReport(prisma, { ...range, by: 'offer', affiliateId: p2.id });
    expect(mine).toEqual([expect.objectContaining({ received: 2, sent: 1 })]);
  });
});
