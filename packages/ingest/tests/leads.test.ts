/**
 * Leads (P4 step 4.12, LEAD-1, LEAD-2, LEAD-4) against the real database and a real advertiser
 * server on this machine. "Done when no lead is lost or sent twice when the advertiser's system
 * fails half-way": the server answers 500, takes the lead and never answers, drops the connection,
 * or is not there; the sender stops mid-send; two senders run at once.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { markCompliant } from '@fb/engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applyLeadStatus,
  deliverDueLeads,
  encryptLeadSecret,
  eraseDueLeads,
  leadFields,
  markLeadArrived,
  recoverStuckLeads,
  sendLeadAgain,
  type takeLead,
  takeLeadOnce,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const users: string[] = [];
const advertisers: string[] = [];
const offers: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
// A clock of its own in 2031: the worker running beside the tests never finds these leads due
const NOW = new Date('2031-06-04T10:00:00Z');
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

// ─── The advertiser's server ─────────────────────────────────────────

type Mode = 'ok' | 'fail' | 'reject' | 'slow' | 'drop';
interface Call {
  key: string;
  headers: IncomingMessage['headers'];
  body: string;
}
const adv = {
  mode: 'ok' as Mode,
  /** Answer `fail` this many times, then `ok` */
  failTimes: 0,
  calls: [] as Call[],
  /** What it kept, by Idempotency-Key, and how many times it got each */
  kept: new Map<string, number>(),
  reset() {
    this.mode = 'ok';
    this.failTimes = 0;
    this.calls = [];
    this.kept.clear();
  },
};
let server: Server;
let url = '';
let closedUrl = '';

function startServer() {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      const key = String(req.headers['idempotency-key'] ?? '');
      adv.calls.push({ key, headers: req.headers, body });
      const mode = adv.failTimes > 0 ? (adv.failTimes--, 'fail') : adv.mode;
      if (mode === 'fail') {
        res.writeHead(503, { 'content-type': 'application/json' }).end('{"reason":"busy"}');
        return;
      }
      if (mode === 'reject') {
        res.writeHead(400, { 'content-type': 'application/json' }).end('{"reason":"bad phone"}');
        return;
      }
      // It keeps the lead (once per key), and then may not answer
      adv.kept.set(key, (adv.kept.get(key) ?? 0) + 1);
      if (mode === 'drop') return req.socket.destroy();
      const answer = () =>
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ status: 'accepted', data: { id: `ADV-${adv.kept.size}` } }));
      if (mode === 'slow') setTimeout(answer, 3500);
      else answer();
    });
  });
  return new Promise<void>((ok) =>
    server.listen(0, '127.0.0.1', () => {
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/leads`;
      ok();
    }),
  );
}

async function closedPort() {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', () => ok()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return `http://127.0.0.1:${port}/leads`;
}

// ─── The brand's settings, put back afterwards ───────────────────────

let settingsBefore: Prisma.LeadSettingsGetPayload<object> | null = null;
let consentVersion = 0;
const consentIds: string[] = [];

async function setSettings(data: Partial<Prisma.LeadSettingsUncheckedCreateInput>) {
  await prisma.leadSettings.upsert({
    where: { brandId: DEFAULT_BRAND_ID },
    create: { brandId: DEFAULT_BRAND_ID, ...data },
    update: data,
  });
}

async function partner() {
  const user = await prisma.user.create({
    data: {
      email: `lead.${run}.${++n}@fb.test`,
      name: `Lead test ${n}`,
      role: 'AFFILIATE',
      status: 'ACTIVE',
    },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: 'ACTIVE',
      userId: user.id,
      referralCode: `LT${randomBytes(4).toString('hex').toUpperCase()}`,
    },
  });
  await markCompliant(prisma, a.id);
  return a;
}

async function product(data: Partial<Prisma.LeadProductUncheckedCreateInput> = {}, secret?: string) {
  const a = await prisma.advertiser.create({ data: { name: uid('Lead advertiser'), status: 'active' } });
  advertisers.push(a.id);
  const o = await prisma.offer.create({
    data: { advertiserId: a.id, name: uid('Lead offer'), status: 'ACTIVE', joining: 'OPEN' },
  });
  offers.push(o.id);
  const p = await prisma.leadProduct.create({
    data: {
      brandId: DEFAULT_BRAND_ID,
      offerId: o.id,
      enabled: true,
      forward: true,
      url,
      answer: { okPath: 'status', okValues: ['accepted'], idPath: 'data.id', reasonPath: 'reason' },
      retries: { attempts: 3, minutes: [1, 5] },
      timeoutSeconds: 2,
      duplicate: { match: 'off', days: 30, across: 'offer' },
      ...data,
    },
  });
  if (secret)
    await prisma.leadProduct.update({
      where: { id: p.id },
      data: { authSecret: encryptLeadSecret(p.id, 'auth', secret) },
    });
  return { offer: o, product: p };
}

let seq = 0;
const visitor = (over: Record<string, unknown> = {}) => {
  seq++;
  return {
    first_name: 'Ana',
    last_name: `García ${seq}`,
    email: `ana.${run}.${seq}@example.com`,
    phone: `+3461${String(1_000_000 + seq).slice(-7)}`,
    country: 'ES',
    ...over,
  };
};
const consent = () => ({
  given: true,
  at: new Date(NOW.getTime() - 60_000).toISOString(),
  version: consentVersion,
});

async function take(
  affiliateId: string,
  offerId: string,
  over: Partial<Parameters<typeof takeLead>[1]['lead']> = {},
) {
  return takeLeadOnce(prisma, {
    brandId: DEFAULT_BRAND_ID,
    affiliateId,
    offerId,
    now: NOW,
    lead: { fields: visitor(), consent: consent(), ...over },
  });
}
const send = (offerId: string, now = NOW, extra: Parameters<typeof deliverDueLeads>[1] = {}) =>
  deliverDueLeads(prisma, { now, offerIds: [offerId], allowPrivateNetworks: true, ...extra });
const lead = (id: string) =>
  prisma.lead.findUniqueOrThrow({ where: { id }, include: { tries: { orderBy: { number: 'asc' } } } });
const idOf = (r: Awaited<ReturnType<typeof take>>) => {
  if (!r.taken) throw new Error(`not taken: ${JSON.stringify(r)}`);
  return r.lead.id;
};

beforeAll(async () => {
  await startServer();
  closedUrl = await closedPort();
  settingsBefore = await prisma.leadSettings.findUnique({ where: { brandId: DEFAULT_BRAND_ID } });
  const last = await prisma.leadConsentText.findFirst({
    where: { brandId: DEFAULT_BRAND_ID },
    orderBy: { version: 'desc' },
  });
  consentVersion = (last?.version ?? 0) + 1;
  const c = await prisma.leadConsentText.create({
    data: {
      brandId: DEFAULT_BRAND_ID,
      version: consentVersion,
      texts: { en: 'I agree to be contacted.', es: 'Acepto que me contacten.' },
    },
  });
  consentIds.push(c.id);
  await setSettings({ retentionDays: 90, consentMaxAgeHours: 24 });
});
beforeEach(() => adv.reset());

afterAll(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  await prisma.lead.deleteMany({ where: { offerId: { in: offers } } });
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

describe('taking leads (LEAD-1)', () => {
  it('keeps a lead encrypted, and gives the same lead back for the same partner ID', async () => {
    const a = await partner();
    const { offer } = await product();
    const first = await take(a.id, offer.id, { partnerRef: 'ref-1', subIds: { sub1: 'camp' } });
    expect(first).toMatchObject({ taken: true, again: false, lead: { state: 'QUEUED' } });
    const again = await take(a.id, offer.id, { partnerRef: 'ref-1' });
    expect(again).toMatchObject({ taken: true, again: true });
    expect(idOf(again)).toBe(idOf(first));
    const l = await lead(idOf(first));
    expect(l.data).not.toContain('example.com');
    expect(leadFields(l)?.fields.email).toMatch(/^ana\./);
    expect(leadFields(l)?.consentText).toBe('I agree to be contacted.');
    expect(l.consentVersion).toBe(consentVersion);
  });

  it('the same partner ID sent twice at once makes one lead', async () => {
    const a = await partner();
    const { offer } = await product();
    const fields = visitor();
    const both = await Promise.all([
      take(a.id, offer.id, { partnerRef: 'twin', fields }),
      take(a.id, offer.id, { partnerRef: 'twin', fields }),
    ]);
    expect(new Set(both.map(idOf)).size).toBe(1);
    expect(await prisma.lead.count({ where: { offerId: offer.id } })).toBe(1);
  });

  it('refuses with a reason and keeps no details of a refused lead', async () => {
    const a = await partner();
    const { offer } = await product();
    const r = await take(a.id, offer.id, { partnerRef: 'bad-1', fields: visitor({ phone: '612345678' }) });
    expect(r).toMatchObject({ taken: false, status: 422, reason: 'phone', field: 'phone' });
    const l = await prisma.lead.findFirstOrThrow({ where: { offerId: offer.id } });
    expect(l).toMatchObject({ state: 'REFUSED', data: null, emailHash: null, partnerRef: null });
    // Fixed and sent again with the same ID: taken
    expect(await take(a.id, offer.id, { partnerRef: 'bad-1' })).toMatchObject({ taken: true, again: false });
    expect(
      await take(a.id, offer.id, { consent: { ...consent(), version: consentVersion + 5 } }),
    ).toMatchObject({
      reason: 'consent',
    });
    expect(await take(a.id, offer.id, { consent: null })).toMatchObject({ reason: 'consent' });
  });

  it('follows the offer’s countries, duplicates and caps, as staff change them', async () => {
    const a = await partner();
    const { offer, product: p } = await product({ countries: ['DE'] });
    expect(await take(a.id, offer.id)).toMatchObject({ reason: 'country' });
    await prisma.leadProduct.update({
      where: { id: p.id },
      data: { countries: ['ES'], duplicate: { match: 'email', days: 30, across: 'offer' } },
    });
    const fields = visitor();
    expect((await take(a.id, offer.id, { fields })).taken).toBe(true);
    expect(await take(a.id, offer.id, { fields: { ...fields, phone: '+34699999999' } })).toMatchObject({
      reason: 'duplicate',
    });
    await prisma.leadProduct.update({
      where: { id: p.id },
      data: { duplicate: { match: 'phone', days: 30, across: 'offer' } },
    });
    expect((await take(a.id, offer.id, { fields: { ...fields, phone: '+34699999999' } })).taken).toBe(true);
    await prisma.leadProduct.update({
      where: { id: p.id },
      data: { phoneRules: [{ country: 'ES', prefixes: ['349'], minDigits: 11, maxDigits: 11 }] },
    });
    expect(await take(a.id, offer.id)).toMatchObject({ reason: 'phone_country' });
    await prisma.leadProduct.update({ where: { id: p.id }, data: { enabled: false } });
    expect(await take(a.id, offer.id)).toMatchObject({ reason: 'closed' });
  });

  it('holds a partner’s cap under parallel load', async () => {
    const a = await partner();
    const b = await partner();
    const { offer } = await product({ partnerDailyCap: 3, dailyCap: 5 });
    const rs = await Promise.all(Array.from({ length: 8 }, () => take(a.id, offer.id)));
    expect(rs.filter((r) => r.taken)).toHaveLength(3);
    expect(rs.filter((r) => !r.taken && 'reason' in r && r.reason === 'partner_cap')).toHaveLength(5);
    const others = await Promise.all(Array.from({ length: 4 }, () => take(b.id, offer.id)));
    expect(others.filter((r) => r.taken)).toHaveLength(2);
    expect(others.filter((r) => !r.taken && 'reason' in r && r.reason === 'cap')).toHaveLength(2);
  });

  it('a private offer the partner is not let into does not exist for them', async () => {
    const a = await partner();
    const { offer } = await product();
    await prisma.offer.update({ where: { id: offer.id }, data: { visibility: 'PRIVATE' } });
    expect(await take(a.id, offer.id)).toMatchObject({ taken: false, status: 404 });
  });

  it('keeps the details as long as the brand says', async () => {
    const a = await partner();
    const { offer } = await product();
    await setSettings({ retentionDays: 7 });
    const l = await lead(idOf(await take(a.id, offer.id)));
    expect(Math.round(((l.eraseAfter?.getTime() ?? 0) - NOW.getTime()) / 86_400_000)).toBe(7);
    await setSettings({ retentionDays: 90 });
  });
});

describe('forwarding (LEAD-2): no lead lost or sent twice', () => {
  it('sends with the mapping, the lead ID as Idempotency-Key and a signed JWT', async () => {
    const a = await partner();
    const { offer } = await product(
      {
        mapping: [
          { to: 'contact.email', from: 'email' },
          { to: 'contact.name', from: 'first_name' },
          { to: 'contact.phone', from: 'phone_e164' },
          { to: 'ref', from: 'lead_id' },
          { to: 'source', value: 'fb' },
        ],
        headers: [{ name: 'X-Source', value: 'fb' }],
        auth: { type: 'jwt', issuer: 'fb', audience: 'adv', ttlSeconds: 120 },
      },
      'jwt-test-secret',
    );
    const id = idOf(await take(a.id, offer.id, { subIds: { sub1: 'camp' } }));
    expect(await send(offer.id)).toMatchObject({ sent: 1 });
    const call = adv.calls[0] as Call;
    expect(call.key).toBe(id);
    expect(call.headers['x-source']).toBe('fb');
    const body = JSON.parse(call.body);
    expect(body).toMatchObject({ contact: { name: 'Ana' }, ref: id, source: 'fb' });
    expect(body.contact.phone).toMatch(/^\+3461\d{7}$/);
    const [h, p, sig] = String(call.headers.authorization).replace('Bearer ', '').split('.') as [
      string,
      string,
      string,
    ];
    expect(createHmac('sha256', 'jwt-test-secret').update(`${h}.${p}`).digest('base64url')).toBe(sig);
    expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toMatchObject({
      iss: 'fb',
      aud: 'adv',
      sub: id,
    });
    expect(await lead(id)).toMatchObject({ state: 'SENT', externalId: 'ADV-1', attempts: 1 });
  });

  it('a 5xx is tried again after the set wait, then sent once', async () => {
    const a = await partner();
    const { offer } = await product();
    const id = idOf(await take(a.id, offer.id));
    adv.failTimes = 1;
    expect(await send(offer.id)).toMatchObject({ retrying: 1 });
    expect(await lead(id)).toMatchObject({ state: 'QUEUED', attempts: 1, lastError: 'busy' });
    expect(await send(offer.id)).toMatchObject({ sent: 0 }); // not due yet: the wait is a minute
    expect(await send(offer.id, later(2))).toMatchObject({ sent: 1 });
    const l = await lead(id);
    expect(l.tries.map((t) => t.outcome)).toEqual(['retry', 'sent']);
    expect(adv.kept.get(id)).toBe(1);
  });

  it('turned down is final; out of tries is failed', async () => {
    const a = await partner();
    const { offer } = await product();
    const id = idOf(await take(a.id, offer.id));
    adv.mode = 'reject';
    expect(await send(offer.id)).toMatchObject({ rejected: 1 });
    expect(await lead(id)).toMatchObject({ state: 'REJECTED', lastError: 'bad phone' });
    const id2 = idOf(await take(a.id, offer.id));
    adv.mode = 'fail';
    await send(offer.id);
    await send(offer.id, later(2));
    await send(offer.id, later(10));
    expect(await lead(id2)).toMatchObject({ state: 'FAILED', attempts: 3 });
    expect(adv.calls.filter((c) => c.key === id2)).toHaveLength(3);
  });

  it('nobody there (connection refused): tried again, nothing lost', async () => {
    const a = await partner();
    const { offer, product: p } = await product({ url: closedUrl });
    const id = idOf(await take(a.id, offer.id));
    expect(await send(offer.id)).toMatchObject({ retrying: 1 });
    await prisma.leadProduct.update({ where: { id: p.id }, data: { url } });
    expect(await send(offer.id, later(2))).toMatchObject({ sent: 1 });
    expect(adv.kept.get(id)).toBe(1);
  });

  it('took it but never answered, not idempotent: unclear, never sent again by itself', async () => {
    const a = await partner();
    const { offer } = await product({ idempotent: false });
    const id = idOf(await take(a.id, offer.id));
    adv.mode = 'slow';
    expect(await send(offer.id)).toMatchObject({ unclear: 1 });
    expect(await lead(id)).toMatchObject({ state: 'UNCLEAR' });
    adv.mode = 'ok';
    expect(await send(offer.id, later(60))).toMatchObject({ sent: 0, retrying: 0 });
    expect(adv.kept.get(id)).toBe(1);
    // Staff checked with the advertiser: it arrived
    expect(await markLeadArrived(prisma, id, 'ADV-77')).toBe(true);
    expect(await lead(id)).toMatchObject({ state: 'SENT', externalId: 'ADV-77' });
  });

  it('dropped connection, idempotent advertiser: sent again with the same key, kept once', async () => {
    const a = await partner();
    const { offer } = await product({ idempotent: true });
    const id = idOf(await take(a.id, offer.id));
    adv.mode = 'drop';
    expect(await send(offer.id)).toMatchObject({ retrying: 1 });
    adv.mode = 'ok';
    expect(await send(offer.id, later(2))).toMatchObject({ sent: 1 });
    expect(adv.calls.map((c) => c.key)).toEqual([id, id]);
    expect(adv.kept.size).toBe(1);
  });

  it('the sender stopped mid-send: recovered by the lease, as the advertiser allows', async () => {
    const a = await partner();
    const idem = await product({ idempotent: true });
    const not = await product({ idempotent: false });
    const ids = [idOf(await take(a.id, idem.offer.id)), idOf(await take(a.id, not.offer.id))];
    // As if a worker claimed them and stopped: SENDING with a try open and the lease run out
    for (const id of ids) {
      await prisma.lead.update({
        where: { id },
        data: { state: 'SENDING', attempts: 1, nextAttemptAt: null, leaseUntil: later(-1) },
      });
      await prisma.leadAttempt.create({
        data: { brandId: DEFAULT_BRAND_ID, leadId: id, number: 1, outcome: 'sending', startedAt: later(-5) },
      });
    }
    expect(await recoverStuckLeads(prisma, { now: NOW, offerIds: [idem.offer.id, not.offer.id] })).toBe(2);
    expect(await lead(ids[1] as string)).toMatchObject({ state: 'UNCLEAR' });
    expect(await send(idem.offer.id)).toMatchObject({ sent: 1 });
    expect(await send(not.offer.id, later(60))).toMatchObject({ sent: 0 });
    expect(adv.calls.map((c) => c.key)).toEqual([ids[0]]);
    expect((await lead(ids[0] as string)).tries.map((t) => t.outcome)).toEqual(['unclear', 'sent']);
  });

  it('a lease not yet run out is left alone (a slow answer is not a stop)', async () => {
    const a = await partner();
    const { offer } = await product({ idempotent: true });
    const id = idOf(await take(a.id, offer.id));
    await prisma.lead.update({
      where: { id },
      data: { state: 'SENDING', attempts: 1, leaseUntil: later(1) },
    });
    expect(await recoverStuckLeads(prisma, { now: NOW, offerIds: [offer.id] })).toBe(0);
    expect(await send(offer.id)).toMatchObject({ sent: 0 });
    expect(adv.calls).toHaveLength(0);
  });

  it('an answer that comes after the lease ran out still settles the lead, and it is not sent again', async () => {
    const a = await partner();
    const { offer } = await product({ idempotent: true });
    const id = idOf(await take(a.id, offer.id));
    const r = await send(offer.id, NOW, {
      send: async () => {
        // While we wait, another sender takes this send for stopped and queues it again
        await prisma.lead.update({ where: { id }, data: { leaseUntil: later(-1) } });
        await recoverStuckLeads(prisma, { now: NOW, offerIds: [offer.id] });
        return {
          ok: true,
          code: 200,
          ms: 5,
          error: null,
          retryable: false,
          body: '{"status":"accepted","data":{"id":"ADV-L"}}',
          written: true,
        };
      },
    });
    expect(r).toMatchObject({ sent: 1 });
    const l = await lead(id);
    expect(l).toMatchObject({ state: 'SENT', externalId: 'ADV-L' });
    expect(l.tries[0]?.error).toMatch(/after we stopped waiting/);
    expect(await send(offer.id, later(5))).toMatchObject({ sent: 0 });
  });

  it('two senders at once send each lead once', async () => {
    const a = await partner();
    const { offer } = await product();
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(idOf(await take(a.id, offer.id)));
    const [x, y] = await Promise.all([send(offer.id), send(offer.id)]);
    expect((x?.sent ?? 0) + (y?.sent ?? 0)).toBe(6);
    expect(adv.calls).toHaveLength(6);
    expect(new Set(adv.calls.map((c) => c.key))).toEqual(new Set(ids));
  });

  it('staff send a failed lead again', async () => {
    const a = await partner();
    const { offer } = await product({ retries: { attempts: 1, minutes: [] } });
    const id = idOf(await take(a.id, offer.id));
    adv.mode = 'fail';
    expect(await send(offer.id)).toMatchObject({ failed: 1 });
    expect(await sendLeadAgain(prisma, id, NOW)).toBe(true);
    adv.mode = 'ok';
    expect(await send(offer.id)).toMatchObject({ sent: 1 });
  });
});

describe('calling hours (LEAD-4) and keeping leads', () => {
  it('waits for the advertiser’s hours, as staff set them', async () => {
    const a = await partner();
    // Closed all day today (in UTC), open tomorrow
    const tomorrow = ((NOW.getUTCDay() + 7) % 7) + 1; // 1 = Monday … 7 = Sunday, for tomorrow
    const { offer, product: p } = await product({
      schedule: {
        mode: 'custom',
        timeZone: 'UTC',
        windows: [{ days: [tomorrow], from: '00:00', to: '24:00' }],
      },
    });
    const id = idOf(await take(a.id, offer.id));
    const l = await lead(id);
    expect(l.nextAttemptAt?.getTime()).toBeGreaterThan(NOW.getTime());
    expect(await send(offer.id)).toMatchObject({ sent: 0 });
    expect(adv.calls).toHaveLength(0);
    // Staff open it at any time: the next round sends it at once
    await prisma.leadProduct.update({
      where: { id: p.id },
      data: { schedule: { mode: 'always', timeZone: 'UTC', windows: [] } },
    });
    await prisma.lead.update({ where: { id }, data: { nextAttemptAt: NOW } });
    expect(await send(offer.id)).toMatchObject({ sent: 1 });
  });

  it('takes the advertiser’s statuses through the offer’s map', async () => {
    const a = await partner();
    const { offer } = await product({ statusMap: [{ theirs: 'FTD', ours: 'bought' }] });
    const id = idOf(await take(a.id, offer.id));
    await send(offer.id);
    expect(
      await applyLeadStatus(prisma, { offerId: offer.id, externalId: 'ADV-1', theirs: 'ftd' }),
    ).toMatchObject({
      ok: true,
      leadId: id,
      status: 'bought',
    });
    expect(
      await applyLeadStatus(prisma, { offerId: offer.id, leadId: id, theirs: 'callback-later' }),
    ).toMatchObject({
      ok: false,
      status: 422,
    });
    expect(await prisma.leadStatusChange.count({ where: { leadId: id } })).toBe(1);
  });

  it('erases the details after the set time; an unsent lead cannot be sent any more', async () => {
    const a = await partner();
    const { offer } = await product({ forward: false });
    const kept = idOf(await take(a.id, offer.id));
    expect(await lead(kept)).toMatchObject({ state: 'WAITING' });
    await eraseDueLeads(prisma, later(91 * 24 * 60));
    const l = await lead(kept);
    expect(l).toMatchObject({ data: null, emailHash: null, phoneHash: null, state: 'FAILED' });
    expect(l.erasedAt).not.toBeNull();
  });
});
