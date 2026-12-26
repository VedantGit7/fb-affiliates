/**
 * Postbacks (SPEC API-2, API-3) against the real database and a local HTTP server standing in
 * for the partner's tracker: events in, deliveries queued with their macros, signed requests out,
 * retries with backoff, tests and resends.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import type { CanonicalEvent } from '@fb/platforms';
import { newPostbackSecret, verifyPostbackSignature } from '@fb/shared/postbacks';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  deliverDuePostbacks,
  encryptPostbackSecret,
  type IngestContext,
  ingestEvent,
  POSTBACK_MAX_ATTEMPTS,
  resendDelivery,
  sendPostbackRequest,
  sendTestPostback,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `pb_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
const at = new Date('2026-11-02T12:00:00Z');
const local = { allowPrivateNetworks: true };

// ── The partner's tracker ──
interface Hit {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}
let server: Server;
let base = '';
let hits: Hit[] = [];
/** Status codes to answer with, in order; then 200. "hang" never answers. */
let answers: (number | 'hang')[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      hits.push({ method: req.method ?? '', url: `${base}${req.url}`, headers: req.headers, body });
      const a = answers.shift() ?? 200;
      if (a === 'hang') return;
      res.writeHead(a, {
        'content-type': 'text/plain',
        ...(a === 302 && { location: 'http://example.com' }),
      });
      res.end(a === 200 ? 'OK thanks' : `error ${a}`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  hits = [];
  answers = [];
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions, reversals cascade
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } }); // system emails (COMM-1)
  await prisma.user.deleteMany({ where: { id: { in: users } } }); // affiliates, postbacks, deliveries cascade
  await prisma.$disconnect();
});

async function makeAffiliate(extra: Partial<Prisma.AffiliateUncheckedCreateInput> = {}) {
  const user = await prisma.user.create({
    data: { email: `pb.${run}.${++n}@fb.test`, name: 'Postback test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `PB${randomBytes(4).toString('hex').toUpperCase()}`,
      ...extra,
    },
  });
  affiliates.push(a.id);
  // 10% of every purchase, so commissions are easy to check
  const plan = await prisma.commissionPlan.create({
    data: {
      name: uid('plan'),
      type: 'REVSHARE',
      revSharePercent: '10',
      revShareScope: 'ALL_PURCHASES',
      holdDays: 14,
    },
  });
  plans.push(plan.id);
  await prisma.planAssignment.create({
    data: { planId: plan.id, affiliateId: a.id, effectiveFrom: new Date('2026-01-01') },
  });
  return a;
}

const secrets = new Map<string, string>();
async function makePostback(
  affiliateId: string,
  trigger: 'SIGNUP' | 'FIRST_PURCHASE' | 'PURCHASE' | 'REFUND',
  extra: Partial<Prisma.PostbackUncheckedCreateInput> = {},
  query = 'e={event}&cid={click_id}&s1={s1}&c={campaign}&com={commission}&cur={currency}&amt={amount}&o={order_ref}&id={event_id}',
) {
  const pb = await prisma.postback.create({
    data: { affiliateId, trigger, urlTemplate: `${base}/pb?${query}`, secretEnc: 'pending', ...extra },
  });
  const secret = newPostbackSecret();
  secrets.set(pb.id, secret);
  return prisma.postback.update({
    where: { id: pb.id },
    data: { secretEnc: encryptPostbackSecret(pb.id, secret) },
  });
}

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type'>) =>
  ingestEvent(
    prisma,
    { externalId: uid('ev'), occurredAt: at, trader: { externalId: uid('tr') }, raw: {}, ...e },
    ctx,
    { now: new Date(at.getTime() + 3_600_000) },
  );

/** A trader who came through the affiliate's link (campaign and s1 set), signed up. */
async function signup(affiliateId: string, campaignId?: string) {
  const click = await prisma.click.create({
    data: { affiliateId, campaignId, s1: 'sub one&two', createdAt: new Date(at.getTime() - 86_400_000) },
  });
  const trader = { externalId: uid('tr') };
  const r = await ingest({ type: 'SIGNUP', trader, attribution: { clickId: click.id } });
  expect(r.status).toBe('PROCESSED');
  return { trader, click, signupId: r.eventId };
}

const deliveriesOf = (affiliateId: string) =>
  prisma.postbackDelivery.findMany({ where: { affiliateId }, orderBy: { createdAt: 'asc' } });
const params = (url: string) => Object.fromEntries(new URL(url).searchParams);
const deliver = (affiliateId: string, now = new Date(), opts = {}) =>
  deliverDuePostbacks(prisma, { ...local, now, affiliateIds: [affiliateId], ...opts });

describe('queueing', () => {
  it('fills the macros for sign-up, first purchase, purchase and refund', async () => {
    const a = await makeAffiliate();
    const campaign = await prisma.campaign.create({
      data: { affiliateId: a.id, key: 'yt-review', name: 'YouTube' },
    });
    for (const t of ['SIGNUP', 'FIRST_PURCHASE', 'PURCHASE', 'REFUND'] as const) await makePostback(a.id, t);

    const { trader, click, signupId } = await signup(a.id, campaign.id);
    const p1 = await ingest({ type: 'PURCHASE', trader, amountCents: 20_000, currency: 'USD' });
    const p2 = await ingest({
      type: 'PURCHASE',
      trader,
      amountCents: 10_000,
      currency: 'USD',
      occurredAt: new Date(at.getTime() + 1000),
    });
    const purchase = await prisma.platformEvent.findUniqueOrThrow({ where: { id: p1.eventId } });
    const rf = await ingest({
      type: 'REFUND',
      trader,
      orderId: purchase.externalId,
      amountCents: 5_000,
      currency: 'USD',
    });

    const ds = await deliveriesOf(a.id);
    const by = (eventId: string, trigger: string) =>
      ds.find((d) => d.eventId === eventId && d.trigger === trigger);
    expect(ds.map((d) => d.trigger).sort()).toEqual(
      ['FIRST_PURCHASE', 'PURCHASE', 'PURCHASE', 'REFUND', 'SIGNUP'].sort(),
    );
    expect(ds.every((d) => d.status === 'PENDING' && d.method === 'GET' && !d.isTest)).toBe(true);

    const s = params((by(signupId, 'SIGNUP') as { url: string }).url);
    expect(s).toMatchObject({
      e: 'signup',
      cid: click.id,
      s1: 'sub one&two',
      c: 'yt-review',
      com: '0.00',
      o: '',
    });
    expect(s.id).toBe(signupId);

    const first = params((by(p1.eventId, 'FIRST_PURCHASE') as { url: string }).url);
    expect(first).toMatchObject({ e: 'first_purchase', com: '20.00', cur: 'USD', amt: '', o: p1.eventId });
    expect(params((by(p1.eventId, 'PURCHASE') as { url: string }).url).e).toBe('purchase');
    expect(params((by(p2.eventId, 'PURCHASE') as { url: string }).url).com).toBe('10.00');
    expect(by(p2.eventId, 'FIRST_PURCHASE')).toBeUndefined();

    const r = params((by(rf.eventId, 'REFUND') as { url: string }).url);
    expect(r).toMatchObject({ e: 'refund', com: '-5.00', o: p1.eventId, amt: '' });
  });

  it('shares the sale amount only when staff allow it', async () => {
    const a = await makeAffiliate({ postbackAmounts: true });
    await makePostback(a.id, 'PURCHASE');
    const { trader } = await signup(a.id);
    await ingest({ type: 'PURCHASE', trader, amountCents: 25_000, taxCents: 5_000, currency: 'USD' });
    const [d] = await deliveriesOf(a.id);
    expect(params((d as { url: string }).url)).toMatchObject({ amt: '200.00', com: '20.00' });
  });

  it('respects the campaign filter and paused postbacks, and never queues twice', async () => {
    const a = await makeAffiliate();
    const yt = await prisma.campaign.create({ data: { affiliateId: a.id, key: 'yt', name: 'YT' } });
    const tw = await prisma.campaign.create({ data: { affiliateId: a.id, key: 'tw', name: 'TW' } });
    await makePostback(a.id, 'SIGNUP', { campaignIds: [yt.id] });
    await makePostback(a.id, 'SIGNUP', { isActive: false });
    await signup(a.id, yt.id);
    await signup(a.id, tw.id);
    await signup(a.id); // no campaign
    const ds = await deliveriesOf(a.id);
    expect(ds).toHaveLength(1);
    expect(params((ds[0] as { url: string }).url).c).toBe('yt');

    // The same event again (a webhook sent twice) adds nothing
    const event = await prisma.platformEvent.findUniqueOrThrow({ where: { id: ds[0]?.eventId as string } });
    const again = await ingestEvent(
      prisma,
      {
        type: 'SIGNUP',
        externalId: event.externalId,
        occurredAt: at,
        trader: { externalId: event.traderExternalId as string },
        raw: {},
      },
      ctx,
    );
    expect(again.duplicate).toBe(true);
    expect(await deliveriesOf(a.id)).toHaveLength(1);
  });

  it('queues nothing for events of traders without an affiliate', async () => {
    const a = await makeAffiliate();
    await makePostback(a.id, 'SIGNUP');
    const r = await ingest({ type: 'SIGNUP' });
    expect(r.status).toBe('UNATTRIBUTED');
    expect(await deliveriesOf(a.id)).toHaveLength(0);
  });
});

describe('delivery', () => {
  it('sends a signed GET and records the answer', async () => {
    const a = await makeAffiliate();
    const pb = await makePostback(a.id, 'SIGNUP');
    await signup(a.id);
    const now = new Date();
    expect(await deliver(a.id, now)).toEqual({ sent: 1, retrying: 0, failed: 0, skipped: 0 });
    expect(hits).toHaveLength(1);
    const hit = hits[0] as Hit;
    expect(hit.method).toBe('GET');
    expect(hit.headers['x-fb-event']).toBe('signup');
    expect(hit.headers['user-agent']).toBe('FundedBeyond-Postback/1.0');
    expect(hit.headers['x-fb-test']).toBeUndefined();
    const [d] = await deliveriesOf(a.id);
    expect(hit.headers['x-fb-delivery']).toBe(d?.id);
    expect(
      verifyPostbackSignature(
        secrets.get(pb.id) as string,
        hit.headers['x-fb-signature'] as string,
        { method: 'GET', url: hit.url, body: '' },
        { now },
      ),
    ).toBe(true);
    expect(d).toMatchObject({
      status: 'SENT',
      attempts: 1,
      responseCode: 200,
      nextAttemptAt: null,
      error: null,
    });
    expect(d?.responseBody).toBeNull(); // debug mode is off
    expect(d?.log).toHaveLength(1);
    // Sent once only
    expect(await deliver(a.id, new Date(now.getTime() + 3_600_000))).toMatchObject({ sent: 0 });
  });

  it('sends a POST with a JSON body, and keeps the response in debug mode', async () => {
    const a = await makeAffiliate();
    const pb = await makePostback(a.id, 'SIGNUP', {
      method: 'POST',
      debugUntil: new Date(Date.now() + 3_600_000),
    });
    await signup(a.id);
    const now = new Date();
    await deliver(a.id, now);
    const hit = hits[0] as Hit;
    expect(hit.method).toBe('POST');
    expect(hit.headers['content-type']).toBe('application/json');
    expect(JSON.parse(hit.body)).toMatchObject({ event: 'signup', commission: '0.00', currency: 'USD' });
    expect(
      verifyPostbackSignature(
        secrets.get(pb.id) as string,
        hit.headers['x-fb-signature'] as string,
        {
          method: 'POST',
          url: hit.url,
          body: hit.body,
        },
        { now },
      ),
    ).toBe(true);
    const [d] = await deliveriesOf(a.id);
    expect(d?.responseBody).toBe('OK thanks');
  });

  it('retries 5xx and timeouts with backoff, and stops after the last try', async () => {
    const a = await makeAffiliate();
    await makePostback(a.id, 'SIGNUP');
    await signup(a.id);
    const t0 = new Date();
    answers = [503];
    expect(await deliver(a.id, t0)).toMatchObject({ retrying: 1 });
    let [d] = await deliveriesOf(a.id);
    expect(d).toMatchObject({ status: 'PENDING', attempts: 1, responseCode: 503, error: 'HTTP 503' });
    expect(d?.nextAttemptAt?.getTime()).toBe(t0.getTime() + 60_000);

    // Not due yet
    expect(await deliver(a.id, new Date(t0.getTime() + 30_000))).toMatchObject({ retrying: 0, sent: 0 });

    // A try that gets no answer in time
    answers = ['hang'];
    const t1 = new Date(t0.getTime() + 61_000);
    expect(await deliver(a.id, t1, { timeoutMs: 300 })).toMatchObject({ retrying: 1 });
    [d] = await deliveriesOf(a.id);
    expect(d).toMatchObject({ attempts: 2, responseCode: null, error: 'no answer within 0.3s' });
    expect(d?.nextAttemptAt?.getTime()).toBe(t1.getTime() + 5 * 60_000);

    // Fails until the last try
    await prisma.postbackDelivery.update({
      where: { id: d?.id },
      data: { attempts: POSTBACK_MAX_ATTEMPTS - 1, nextAttemptAt: t1 },
    });
    answers = [500];
    expect(await deliver(a.id, new Date(t1.getTime() + 1000))).toMatchObject({ failed: 1 });
    [d] = await deliveriesOf(a.id);
    expect(d).toMatchObject({ status: 'FAILED', attempts: POSTBACK_MAX_ATTEMPTS, nextAttemptAt: null });

    // Resend: fresh tries, sent now
    const r = await resendDelivery(prisma, d?.id as string, local);
    expect(r).toMatchObject({ status: 'SENT', responseCode: 200 });
    [d] = await deliveriesOf(a.id);
    expect(d).toMatchObject({ status: 'SENT', attempts: 1 });
    expect(d?.log as unknown[]).toHaveLength(4);
    expect(await resendDelivery(prisma, d?.id as string, local)).toBeNull(); // only failed ones
  });

  it('does not retry a 4xx or a redirect', async () => {
    const a = await makeAffiliate();
    await makePostback(a.id, 'SIGNUP');
    await signup(a.id);
    await signup(a.id);
    answers = [404, 302];
    expect(await deliver(a.id)).toMatchObject({ failed: 2 });
    const errors = (await deliveriesOf(a.id)).map((d) => d.error).sort();
    expect(errors).toEqual(['HTTP 302: redirects are not followed', 'HTTP 404']);
    expect(hits).toHaveLength(2); // the redirect was not followed
  });

  it('skips a delivery whose postback was paused or deleted before it was sent', async () => {
    const a = await makeAffiliate();
    const p1 = await makePostback(a.id, 'SIGNUP');
    const p2 = await makePostback(a.id, 'SIGNUP');
    await signup(a.id);
    await prisma.postback.update({ where: { id: p1.id }, data: { isActive: false } });
    await prisma.postback.delete({ where: { id: p2.id } });
    expect(await deliver(a.id)).toMatchObject({ skipped: 2, sent: 0 });
    const errors = (await deliveriesOf(a.id)).map((d) => d.error).sort();
    expect(errors).toEqual(['not sent: the postback is paused', 'not sent: the postback was deleted']);
    expect(hits).toHaveLength(0);
  });

  it('never reaches a private address unless allowed (development)', async () => {
    const a = await makeAffiliate();
    await makePostback(a.id, 'SIGNUP');
    await signup(a.id);
    expect(await deliver(a.id, new Date(), { allowPrivateNetworks: false })).toMatchObject({ failed: 1 });
    const [d] = await deliveriesOf(a.id);
    expect(d).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      error: 'port '.concat(new URL(base).port, ' is not allowed'),
    });
    expect(hits).toHaveLength(0);

    const send = (url: string) =>
      sendPostbackRequest(
        { method: 'GET', url, body: null, secret: 's', deliveryId: 'd', trigger: 'SIGNUP', isTest: false },
        { allowPrivateNetworks: false, timeoutMs: 2000 },
      );
    expect(await send('http://127.0.0.1/pb')).toMatchObject({
      ok: false,
      retryable: false,
      error: 'the address is private or reserved',
    });
    expect(await send('http://localhost/pb')).toMatchObject({
      ok: false,
      retryable: false,
      error: 'the host resolves to a private or reserved address',
    });
  });
});

describe('tests from the portal', () => {
  it('sends sample values now, marked as a test, without retries', async () => {
    const a = await makeAffiliate();
    const pb = await makePostback(a.id, 'PURCHASE', { isActive: false }); // a paused one can be tested
    const r = await sendTestPostback(prisma, pb.id, local);
    expect(r).toMatchObject({ status: 'SENT', responseCode: 200 });
    const hit = hits[0] as Hit;
    expect(hit.headers['x-fb-test']).toBe('1');
    expect(params(hit.url)).toMatchObject({ e: 'purchase', cid: 'test-click-id', com: '15.00', amt: '' });

    answers = [500];
    const failed = await sendTestPostback(prisma, pb.id, local);
    expect(failed).toMatchObject({ status: 'FAILED', responseCode: 500 });
    const ds = await deliveriesOf(a.id);
    expect(ds.every((d) => d.isTest && d.eventId === null)).toBe(true);
    expect(await resendDelivery(prisma, failed.id, local)).toBeNull(); // tests are not resent
  });
});
