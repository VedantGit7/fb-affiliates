/**
 * Network offers in the partner portal and advertiser accounts (P4 step 4.11, NET-1 login, NET-3,
 * NET-6) against the running system: the web app, the tracker and the Events API.
 *
 * Done when an advertiser account is refused by every staff and partner route. Also: partners
 * look through offers, ask with the offer's questions, are let in or turned down (told in their
 * language) and get a link that works; advertisers see only their own results, as the brand
 * chose; staff sign in as an advertiser read-only and audited; advertiser invoices are previewed,
 * numbered without gaps as set, carry refunds to the next one, take payments and are cancelled
 * by the rules; and the permissions hold.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { signEventsRequest } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { API_URL, BASE_URL, TRACKER_URL, uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';

const tag = randomBytes(3).toString('hex');
const MARK = `ZQA${tag.toUpperCase()}`;
const PREFIX = `T${tag.toUpperCase()}`;
const YEAR = new Date().getUTCFullYear();

type Staff = Awaited<ReturnType<typeof signInStaff>>;
type Partner = Awaited<ReturnType<typeof createTestUser>> & { client: TestClient };
let admin: Staff;
let partner: Partner;
let other: Partner;
const advertiser = { client: new TestClient(), email: uniqueEmail('adv-login'), password: '' };
const ids: Record<string, string> = {};
let secret = '';
let saved: { advertiserSees: unknown; invoiceSettings: unknown } | null = null;
let savedLanguages: string[] = [];

const QUESTIONS = [
  { key: 'site', label: { en: 'Your website', es: 'Tu web' }, type: 'text', required: true },
  {
    key: 'traffic',
    label: { en: 'Where your traffic comes from', es: 'De dónde viene tu tráfico' },
    type: 'select',
    options: [
      { en: 'Social media', es: 'Redes sociales' },
      { en: 'Search', es: 'Buscadores' },
    ],
    required: true,
  },
  { key: 'ads', label: { en: 'Do you run paid ads?' }, type: 'yes_no', required: false },
];
const SHOWS = { payouts: true, countries: true, caps: true, category: true, landing: true };

const send = async (events: Record<string, unknown>[]) => {
  const body = JSON.stringify({ events });
  const r = await fetch(`${API_URL}/v1/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-fb-connector': ids.connector as string,
      'x-fb-signature': signEventsRequest(body, secret),
    },
    body,
  });
  expect(r.status).toBe(200);
  const results = (await r.json()).results as { id: string; status: string }[];
  return Promise.all(
    results.map(async (x) => ({
      ...x,
      eventId: (
        await prisma.platformEvent.findFirstOrThrow({
          where: { connectorId: ids.connector as string, externalId: x.id },
          select: { id: true },
        })
      ).id,
    })),
  );
};

/** Fast test traffic is held for review: staff approve it, as they would */
async function approveIfHeld(eventId: string) {
  const review = await prisma.fraudReview.findUnique({ where: { eventId } });
  if (!review || review.status !== 'PENDING') return;
  const ok = await admin.client.request('/api/admin/fraud/reviews', {
    json: { ids: [review.id], decision: 'APPROVED' },
  });
  expect(ok.status).toBe(200);
}

/** A visitor comes by the partner's link and becomes a trader who signs up and deposits */
async function trader(n: number) {
  const r = await fetch(`${TRACKER_URL}/o/${ids.offer}/${partner.affiliate?.referralCode}`, {
    redirect: 'manual',
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/141.0 Safari/537.36' },
  });
  expect(r.status).toBe(302);
  const clickId = new URL(r.headers.get('location') as string).searchParams.get('cid');
  const t = `tr-${tag}-${n}`;
  const [reg] = await send([
    {
      type: 'SIGNUP',
      id: `su-${tag}-${n}`,
      occurred_at: new Date().toISOString(),
      trader: { id: t },
      click_id: clickId,
    },
  ]);
  const [ftd] = await send([
    {
      type: 'PURCHASE',
      id: `p-${tag}-${n}`,
      occurred_at: new Date().toISOString(),
      trader: { id: t },
      amount_cents: 50_000,
      currency: 'USD',
      offer: { goal: 'ftd' },
    },
  ]);
  for (const e of [reg, ftd]) await approveIfHeld((e as { eventId: string }).eventId);
  return { trader: t, reg: (reg as { eventId: string }).eventId, ftd: (ftd as { eventId: string }).eventId };
}

beforeAll(async () => {
  admin = await signInStaff('super_admin');
  const row = await prisma.networkSettings.findUnique({ where: { brandId: 'fb' } });
  saved = row ? { advertiserSees: row.advertiserSees, invoiceSettings: row.invoiceSettings } : null;
  const mk = async (prefix: string): Promise<Partner> => {
    const p = await createTestUser({ role: 'AFFILIATE', prefix });
    const client = new TestClient();
    expect((await client.signIn(p.email, p.password)).status).toBe(200);
    return { ...p, client };
  };
  partner = await mk('mkt-p');
  other = await mk('mkt-o');
  // The brand offers Spanish, and the partner reads the portal in it
  savedLanguages = (await prisma.brand.findUniqueOrThrow({ where: { id: 'fb' } })).portalLanguages;
  await prisma.brand.update({ where: { id: 'fb' }, data: { portalLanguages: ['en', 'es'] } });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });

  // An advertiser in an active status, with every field the brand asks for
  const net = await admin.client.request('/api/admin/network');
  const status = net.body.statuses.find((s: { active: boolean }) => s.active).key;
  const customFields = Object.fromEntries(
    net.body.fields
      .filter((f: { required: boolean }) => f.required)
      .map((f: { key: string; type: string; options?: string[] }) => [
        f.key,
        f.type === 'select' ? f.options?.[0] : f.type === 'number' ? 1 : 'x',
      ]),
  );
  const made = await admin.client.request('/api/admin/network/advertisers', {
    json: { name: `Adv ${MARK}`, status, customFields },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  ids.advertiser = made.body.advertiser.id;
  ids.status = status;
  const second = await admin.client.request('/api/admin/network/advertisers', {
    json: { name: `Other adv ${MARK}`, status, customFields },
  });
  ids.otherAdvertiser = second.body.advertiser.id;
  const conn = await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}/connector`, {
    method: 'POST',
  });
  ids.connector = conn.body.connector.id;
  secret = conn.body.signingSecret;
  await admin.client.request(`/api/admin/integrations/${ids.connector}`, {
    method: 'PATCH',
    json: { status: 'ACTIVE' },
  });
  const offer = await admin.client.request('/api/admin/network/offers', {
    json: { name: `Offer ${MARK}`, advertiserId: ids.advertiser, status: 'ACTIVE', visibility: 'PUBLIC' },
  });
  expect(offer.status).toBe(201);
  ids.offer = offer.body.offer.id;
  expect(
    (
      await admin.client.request(`/api/admin/network/offers/${ids.offer}`, {
        method: 'PATCH',
        json: {
          name: `Offer ${MARK}`,
          advertiserId: ids.advertiser,
          status: 'ACTIVE',
          visibility: 'PUBLIC',
          countries: [],
          linkPattern: '{landing}?cid={click_id}',
          landingPages: [{ language: 'default', url: 'https://adv.example/start' }],
        },
      })
    ).status,
  ).toBe(200);
  for (const g of [
    { key: 'reg', name: 'Registration', eventType: 'SIGNUP', advertiserValue: 5, partnerValue: 3 },
    { key: 'ftd', name: 'First deposit', eventType: 'PURCHASE', advertiserValue: 100, partnerValue: 40 },
  ]) {
    const r = await admin.client.request(`/api/admin/network/offers/${ids.offer}/goals`, {
      json: { ...g, firstOnly: true, advertiserType: 'FIXED', partnerType: 'FIXED' },
    });
    expect(r.status).toBe(201);
  }
  const otherOffer = await admin.client.request('/api/admin/network/offers', {
    json: {
      name: `Not yours ${MARK}`,
      advertiserId: ids.otherAdvertiser,
      status: 'ACTIVE',
      visibility: 'PUBLIC',
    },
  });
  ids.otherOffer = otherOffer.body.offer.id;
}, 90_000);

afterAll(async () => {
  const advertisers = [ids.advertiser, ids.otherAdvertiser].filter(Boolean) as string[];
  const logins = await prisma.advertiserUser.findMany({
    where: { advertiserId: { in: advertisers } },
    select: { userId: true },
  });
  await prisma.platformEvent.deleteMany({ where: { connectorId: ids.connector ?? '' } });
  await prisma.advertiserPayment.deleteMany({ where: { advertiserId: { in: advertisers } } });
  await prisma.networkConversion.updateMany({
    where: { offer: { advertiserId: { in: advertisers } } },
    data: { invoiceId: null },
  });
  await prisma.advertiserInvoice.deleteMany({ where: { advertiserId: { in: advertisers } } });
  await prisma.commission.deleteMany({
    where: {
      affiliateId: { in: [partner?.affiliate?.id, other?.affiliate?.id].filter(Boolean) as string[] },
    },
  });
  await prisma.click.deleteMany({ where: { offer: { advertiserId: { in: advertisers } } } });
  await prisma.offer.deleteMany({ where: { advertiserId: { in: advertisers } } });
  await prisma.connector.deleteMany({ where: { advertiserId: { in: advertisers } } });
  if (ids.advertiser)
    await prisma.trader.deleteMany({
      where: { platform: `adv_${ids.advertiser.toLowerCase()}`.slice(0, 32) },
    });
  await prisma.advertiser.deleteMany({ where: { id: { in: advertisers } } });
  await prisma.user.deleteMany({ where: { id: { in: logins.map((l) => l.userId) } } });
  // Put back what was there; settings this test created are removed, or they would number the next
  // run's invoices from 7
  if (saved) await prisma.networkSettings.update({ where: { brandId: 'fb' }, data: saved as never });
  else await prisma.networkSettings.deleteMany({ where: { brandId: 'fb' } });
  await prisma.brand.update({ where: { id: 'fb' }, data: { portalLanguages: savedLanguages } });
  await cleanup();
}, 90_000);

describe('offers in the partner portal (NET-3)', () => {
  it('staff set how partners join, the texts in each language, what shows and the questions', async () => {
    const bad = await admin.client.request(`/api/admin/network/offers/${ids.offer}/marketplace`, {
      method: 'PATCH',
      json: {
        joining: 'REVIEW',
        portalTexts: {},
        shows: SHOWS,
        questions: [{ key: 'x', label: {}, type: 'text', required: true }],
      },
    });
    expect(bad.status).toBe(400);
    const r = await admin.client.request(`/api/admin/network/offers/${ids.offer}/marketplace`, {
      method: 'PATCH',
      json: {
        joining: 'REVIEW',
        portalTexts: {
          title: { en: `Prop challenge ${MARK}`, es: `Reto prop ${MARK}` },
          description: { en: 'Traders buy a challenge.', es: 'Los traders compran un reto.' },
          terms: { en: 'No brand bidding.', es: 'No pujar por la marca.' },
        },
        shows: { ...SHOWS, landing: false },
        questions: QUESTIONS,
      },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const audit = await prisma.auditLog.findFirst({
      where: { objectId: ids.offer, action: { contains: 'marketplace' } },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.actorId).toBe(admin.user.id);
    const detail = await admin.client.request(`/api/admin/network/offers/${ids.offer}`);
    expect(detail.body.offer).toMatchObject({ joining: 'REVIEW', shows: { landing: false } });
    expect(detail.body.offer.questions).toHaveLength(3);
  });

  it('a partner sees the offer in Spanish with their own payout only, and asks', async () => {
    const list = await partner.client.request('/api/affiliate/network-offers');
    expect(list.status).toBe(200);
    const o = list.body.offers.find((x: { id: string }) => x.id === ids.offer);
    expect(o).toMatchObject({
      name: `Reto prop ${MARK}`,
      description: 'Los traders compran un reto.',
      terms: 'No pujar por la marca.',
      state: 'CAN_APPLY',
      link: null,
      landing: null,
    });
    expect(o.goals.map((g: { value: number }) => g.value).sort()).toEqual([3, 40]);
    expect(o.questions[1]).toMatchObject({
      label: 'De dónde viene tu tráfico',
      options: ['Redes sociales', 'Buscadores'],
    });
    // Never what the advertiser pays
    expect(JSON.stringify(list.body)).not.toMatch(/advertiser|"100"|:100[,}]/i);
    // Not yet: the tracker does not send this partner's visitors
    const before = await fetch(`${TRACKER_URL}/o/${ids.offer}/${partner.affiliate?.referralCode}`, {
      redirect: 'manual',
    });
    expect(before.status).toBe(404);

    const missing = await partner.client.request(`/api/affiliate/network-offers/${ids.offer}`, {
      json: { answers: { traffic: 0 } },
    });
    expect(missing.status).toBe(400);
    // Server texts go out in English; the portal shows them in the partner's language
    expect(missing.body).toMatchObject({ key: 'site', error: 'This question must be answered' });
    const wrong = await partner.client.request(`/api/affiliate/network-offers/${ids.offer}`, {
      json: { answers: { site: 'https://me.example', traffic: 7 } },
    });
    expect(wrong.body.error).toBe('Choose one of the choices');
    const asked = await partner.client.request(`/api/affiliate/network-offers/${ids.offer}`, {
      json: { answers: { site: 'https://me.example', traffic: 1, ads: true } },
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect(asked.body).toMatchObject({ status: 'PENDING', joined: false });
    const again = await partner.client.request(`/api/affiliate/network-offers/${ids.offer}`, {
      json: { answers: { site: 'x', traffic: 0 } },
    });
    expect(again.status).toBe(409);
    const now = await partner.client.request('/api/affiliate/network-offers');
    expect(now.body.offers.find((x: { id: string }) => x.id === ids.offer).state).toBe('PENDING');
  });

  it('staff read the answers and turn the request down with a reason; the partner is told', async () => {
    const list = await admin.client.request('/api/admin/network/applications?status=PENDING');
    const app = list.body.applications.find((a: { offer: { id: string } }) => a.offer.id === ids.offer);
    expect(app.partner.referralCode).toBe(partner.affiliate?.referralCode);
    expect(app.answers).toEqual([
      { question: 'Your website', answer: 'https://me.example' },
      { question: 'Where your traffic comes from', answer: 'Search' },
      { question: 'Do you run paid ads?', answer: 'Yes' },
    ]);
    ids.application = app.id;
    const overview = await admin.client.request('/api/admin/network');
    expect(overview.body.pendingRequests).toBeGreaterThanOrEqual(1);
    const no = await admin.client.request(`/api/admin/network/applications/${app.id}`, {
      method: 'PATCH',
      json: { decision: 'REJECTED', reason: 'Send us your traffic stats first' },
    });
    expect(no.status).toBe(200);
    const note = await prisma.notification.findFirst({
      where: { userId: partner.user.id, kind: 'offer_rejected' },
      orderBy: { createdAt: 'desc' },
    });
    expect(note?.title).toBe(`Se rechazó tu solicitud para promocionar Reto prop ${MARK}`);
    expect(note?.body).toBe('Send us your traffic stats first');
    const seen = await partner.client.request('/api/affiliate/network-offers');
    expect(seen.body.offers.find((x: { id: string }) => x.id === ids.offer)).toMatchObject({
      state: 'REJECTED',
      reason: 'Send us your traffic stats first',
    });
  });

  it('they ask again, are let in, get a link that works, and are told in Spanish', async () => {
    const asked = await partner.client.request(`/api/affiliate/network-offers/${ids.offer}`, {
      json: { answers: { site: 'https://me.example', traffic: 0 } },
    });
    expect(asked.status).toBe(201);
    const yes = await admin.client.request(`/api/admin/network/applications/${ids.application}`, {
      method: 'PATCH',
      json: { decision: 'APPROVED' },
    });
    expect(yes.status).toBe(200);
    const note = await prisma.notification.findFirst({
      where: { userId: partner.user.id, kind: 'offer_approved' },
      orderBy: { createdAt: 'desc' },
    });
    expect(note?.title).toBe(`Ya puedes promocionar Reto prop ${MARK}`);
    expect(note?.body).toBe('Tu enlace está en la página Ofertas.');
    const seen = await partner.client.request('/api/affiliate/network-offers');
    const o = seen.body.offers.find((x: { id: string }) => x.id === ids.offer);
    expect(o.state).toBe('JOINED');
    expect(o.link).toBe(`${TRACKER_URL}/o/${ids.offer}/${partner.affiliate?.referralCode}`);
    const go = await fetch(o.link, { redirect: 'manual' });
    expect(go.status).toBe(302);
    const audit = await prisma.auditLog.findFirst({
      where: { objectId: ids.application },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.actorId).toBe(admin.user.id);
  });

  it('when joining is automatic, a partner who answers is let in at once; when open, nobody asks', async () => {
    await admin.client.request(`/api/admin/network/offers/${ids.offer}/marketplace`, {
      method: 'PATCH',
      json: { joining: 'AUTO', portalTexts: {}, shows: SHOWS, questions: QUESTIONS },
    });
    const r = await other.client.request(`/api/affiliate/network-offers/${ids.offer}`, {
      json: { answers: { site: 'https://other.example', traffic: 0 } },
    });
    expect(r.body).toMatchObject({ status: 'APPROVED', joined: true });
    const go = await fetch(`${TRACKER_URL}/o/${ids.offer}/${other.affiliate?.referralCode}`, {
      redirect: 'manual',
    });
    expect(go.status).toBe(302);
    // Without texts the offer's own name shows
    const seen = await other.client.request('/api/affiliate/network-offers');
    expect(seen.body.offers.find((x: { id: string }) => x.id === ids.offer).name).toBe(`Offer ${MARK}`);

    await admin.client.request(`/api/admin/network/offers/${ids.offer}/marketplace`, {
      method: 'PATCH',
      json: { joining: 'OPEN', portalTexts: {}, shows: { ...SHOWS, payouts: false }, questions: [] },
    });
    const open = await other.client.request(`/api/affiliate/network-offers/${ids.offer}`, {
      json: { answers: {} },
    });
    expect(open.status).toBe(400);
    const listed = (await other.client.request('/api/affiliate/network-offers')).body.offers.find(
      (x: { id: string }) => x.id === ids.offer,
    );
    expect(listed).toMatchObject({ state: 'CAN_PROMOTE', goals: null });
    expect((await other.client.request('/api/affiliate/network-offers?brief=1')).body.any).toBe(true);
  });
});

describe('advertiser logins and their portal (NET-1)', () => {
  it('staff add a login; it gets an invite and chooses a password', async () => {
    const t0 = new Date();
    const r = await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}/logins`, {
      json: { name: 'Ada Adv', email: advertiser.email },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ids.login = r.body.id;
    const dup = await admin.client.request(`/api/admin/network/advertisers/${ids.otherAdvertiser}/logins`, {
      json: { name: 'Ada again', email: advertiser.email },
    });
    expect(dup.status).toBe(409);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: advertiser.email } });
    trackUser(user.id);
    expect(user).toMatchObject({ role: 'ADVERTISER', status: 'ACTIVE' });
    const listed = await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}/logins`);
    expect(listed.body.logins[0]).toMatchObject({ email: advertiser.email, invitePending: true });

    const msg = await waitForEmail(advertiser.email, t0);
    // The link works for the invitation hours (Partners → Invited), not a reset link's hour (6.69)
    const { inviteLinkHours } = await prisma.brand.findUniqueOrThrow({
      where: { id: DEFAULT_BRAND_ID },
      select: { inviteLinkHours: true },
    });
    const [stretched] = await prisma.verification.findMany({
      where: { value: user.id, identifier: { startsWith: 'reset-password:' } },
    });
    expect(Math.abs(stretched.expiresAt.getTime() - Date.now() - inviteLinkHours * 3_600_000)).toBeLessThan(
      5 * 60_000,
    );
    expect(msg.Subject).toMatch(/advertiser login/i);
    const link = await linkFromEmail(msg, '/reset-password/');
    const landing = await fetch(link.replace(/^https?:\/\/[^/]+/, BASE_URL), { redirect: 'manual' });
    const target = new URL(landing.headers.get('location') ?? '', BASE_URL);
    expect(target.searchParams.get('invite')).toBe('advertiser');
    advertiser.password = `adv-${randomBytes(8).toString('hex')}`;
    expect(
      (
        await advertiser.client.request('/api/auth/reset-password', {
          json: { newPassword: advertiser.password, token: target.searchParams.get('token') },
        })
      ).status,
    ).toBe(200);
    expect((await advertiser.client.signIn(advertiser.email, advertiser.password)).status).toBe(200);
    const me = await advertiser.client.request('/api/auth/me');
    expect(me.body.user).toMatchObject({
      role: 'ADVERTISER',
      advertiser: { id: ids.advertiser, name: `Adv ${MARK}` },
    });
  });

  it('is refused by every staff and partner route (done when)', async () => {
    const root = join(__dirname, '../../src/app/api');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (f === 'route.ts') files.push(p);
      }
    };
    for (const d of ['admin', 'affiliate', 'notifications', 'brands']) walk(join(root, d));
    expect(files.length).toBeGreaterThan(200);
    const tried: string[] = [];
    for (const file of files) {
      const path = `/api/${relative(root, file).split(sep).slice(0, -1).join('/')}`.replace(
        /\[[^\]]+\]/g,
        'x',
      );
      const src = readFileSync(file, 'utf8');
      const methods = [...src.matchAll(/export (?:async function|const) (GET|POST|PUT|PATCH|DELETE)\b/g)].map(
        (m) => m[1] as string,
      );
      for (const method of methods) {
        const r = await advertiser.client.request(path, {
          method,
          ...(method === 'GET' || method === 'DELETE' ? {} : { json: {} }),
        });
        tried.push(`${method} ${path}`);
        expect(r.status, `${method} ${path}`).toBe(403);
        expect(r.body?.code, `${method} ${path}`).toBe('ADVERTISER_ACCOUNT');
      }
    }
    expect(tried.length).toBeGreaterThan(300);
    // Staff and partner pages send it to its own portal
    for (const page of [
      '/admin',
      '/admin/network',
      '/affiliate',
      '/affiliate/offers',
      '/account/notifications',
    ]) {
      const r = await advertiser.client.request(page);
      expect(r.status, page).toBe(307);
      expect(new URL(r.headers.get('location') as string, BASE_URL).pathname, page).toBe('/advertiser');
    }
    // What it may open: who is signed in, its sign-in settings and its own portal
    expect((await advertiser.client.request('/api/auth/me')).status).toBe(200);
    expect((await advertiser.client.request('/account/security')).status).toBe(200);
    expect((await advertiser.client.request('/advertiser')).status).toBe(200);
    // And nobody else opens the portal
    expect((await partner.client.request('/api/advertiser')).status).toBe(403);
    expect((await admin.client.request('/api/advertiser')).status).toBe(403);
    expect((await new TestClient().request('/api/advertiser')).status).toBe(401);
  }, 300_000);

  it('shows only its own offers and results, without partner amounts or the margin, as the brand chose', async () => {
    const t1 = await trader(1);
    const ftd = await prisma.networkConversion.findUniqueOrThrow({ where: { eventId: t1.ftd } });
    expect(ftd).toMatchObject({ status: 'APPROVED', advertiserCents: 10_000, partnerCents: 4_000 });
    ids.ftd1 = t1.ftd;
    await admin.client.request('/api/admin/network/portal-settings', {
      method: 'PUT',
      json: {
        advertiserSees: { partner: 'code', country: true, refused: true, caps: true, trader: false },
        invoiceSettings: {
          prefix: PREFIX,
          startAt: 7,
          termsDays: 10,
          notes: `Thanks ${MARK}`,
          footer: `IBAN ${MARK}`,
        },
      },
    });
    const r = await advertiser.client.request('/api/advertiser');
    expect(r.status).toBe(200);
    expect(r.body.advertiser).toEqual({ id: ids.advertiser, name: `Adv ${MARK}` });
    expect(r.body.offers.map((o: { id: string }) => o.id)).toEqual([ids.offer]);
    expect(r.body.totals).toMatchObject({ results: 2, chargedCents: 10_500 });
    const row = r.body.results.find((x: { goal: string }) => x.goal === 'First deposit');
    expect(row).toMatchObject({
      chargedCents: 10_000,
      partner: partner.affiliate?.referralCode,
      trader: null,
    });
    const text = JSON.stringify(r.body);
    expect(text).not.toMatch(/partnerCents|overrideCents|marginCents|"4000"|:4000[,}]/);
    expect(text).not.toContain(`Not yours ${MARK}`);

    // The brand changes what advertisers see: the portal shows it at once
    await admin.client.request('/api/admin/network/portal-settings', {
      method: 'PUT',
      json: {
        advertiserSees: { partner: 'none', country: false, refused: false, caps: false, trader: true },
        invoiceSettings: {
          prefix: PREFIX,
          startAt: 7,
          termsDays: 10,
          notes: `Thanks ${MARK}`,
          footer: `IBAN ${MARK}`,
        },
      },
    });
    const after = await advertiser.client.request('/api/advertiser');
    const row2 = after.body.results.find((x: { goal: string }) => x.goal === 'First deposit');
    expect(row2).toMatchObject({ partner: null, country: null, trader: t1.trader });
    expect(after.body.caps).toBeNull();
    const audit = await prisma.auditLog.findFirst({
      where: { action: { contains: 'portal_settings' }, actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toBeTruthy();
  });

  it('staff sign in as the advertiser read-only, audited, and come back', async () => {
    const analyst = await signInStaff('analyst');
    const no = await analyst.client.request('/api/auth/impersonation/advertiser', {
      json: { advertiserUserId: ids.login },
    });
    expect(no.status).toBe(403);
    const staff = await signInStaff('super_admin');
    const yes = await staff.client.request('/api/auth/impersonation/advertiser', {
      json: { advertiserUserId: ids.login },
    });
    expect(yes.status, JSON.stringify(yes.body)).toBe(200);
    expect((await staff.client.request('/api/advertiser')).body.advertiser.id).toBe(ids.advertiser);
    // Still refused by staff routes, and changes are blocked
    const adminRoute = await staff.client.request('/api/admin/network');
    expect(adminRoute.body.code).toBe('ADVERTISER_ACCOUNT');
    const change = await staff.client.request('/api/auth/change-password', {
      json: { currentPassword: 'x', newPassword: 'y-very-long-password' },
    });
    expect(change.status).toBe(403);
    expect(change.body.code).toBe('IMPERSONATION');
    const started = await prisma.auditLog.findFirst({
      where: { action: 'advertiser.login_as_started', actorId: staff.user.id, objectId: ids.advertiser },
    });
    expect(started?.payload).toMatchObject({ readOnly: true, advertiserUserId: ids.login });
    const stop = await staff.client.request('/api/auth/impersonation/stop', { json: {} });
    expect(stop.body).toMatchObject({ ok: true, backTo: `/admin/network/advertisers/${ids.advertiser}` });
    expect((await staff.client.request('/api/admin/network')).status).toBe(200);
    expect(
      await prisma.auditLog.count({ where: { action: 'advertiser.login_as_ended', actorId: staff.user.id } }),
    ).toBe(1);
  }, 60_000);
});

describe('network transactions and advertiser invoices (NET-6)', () => {
  it('lists the results with filters, the invoice column and a CSV', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const q = `from=${day}&to=${day}&advertiserId=${ids.advertiser}`;
    const all = await admin.client.request(`/api/admin/network/conversions?${q}`);
    expect(all.body.rows).toHaveLength(2);
    expect(all.body.rows.every((r: { invoice: unknown }) => r.invoice === null)).toBe(true);
    const mine = await admin.client.request(
      `/api/admin/network/conversions?${q}&partner=${partner.affiliate?.referralCode}&status=APPROVED&billed=no`,
    );
    expect(mine.body.rows).toHaveLength(2);
    const nobody = await admin.client.request(`/api/admin/network/conversions?${q}&partner=NOPE${tag}`);
    expect(nobody.body.rows).toHaveLength(0);
    const csv = await admin.client.request(`/api/admin/network/conversions?${q}&format=csv`);
    expect(csv.headers.get('content-type')).toMatch(/text\/csv/);
    expect(String(csv.body).split('\n')[0]).toMatch(/Margin/);
    expect(String(csv.body)).toContain(partner.affiliate?.referralCode as string);
  });

  it('previews, then issues an invoice numbered as set; nothing is billed twice', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const analyst = await signInStaff('analyst');
    expect(
      (
        await analyst.client.request('/api/admin/network/invoices', {
          json: { advertiserId: ids.advertiser, from: day, to: day },
        })
      ).status,
    ).toBe(403);
    const finance = await signInStaff('finance');
    const preview = await finance.client.request('/api/admin/network/invoices', {
      json: { advertiserId: ids.advertiser, from: day, to: day },
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.preview).toMatchObject({ totalCents: 10_500, results: 2 });
    expect(await prisma.advertiserInvoice.count({ where: { advertiserId: ids.advertiser } })).toBe(0);
    const issued = await finance.client.request('/api/admin/network/invoices', {
      json: { advertiserId: ids.advertiser, from: day, to: day, confirm: true },
    });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    expect(issued.body.number).toBe(`${PREFIX}-${YEAR}-0007`);
    ids.inv1 = issued.body.id;
    const inv = await prisma.advertiserInvoice.findUniqueOrThrow({ where: { id: ids.inv1 } });
    expect(inv).toMatchObject({ totalCents: 10_500, notes: `Thanks ${MARK}`, footer: `IBAN ${MARK}` });
    expect(Math.round((inv.dueAt.getTime() - inv.issuedAt.getTime()) / 86_400_000)).toBe(10);
    const again = await finance.client.request('/api/admin/network/invoices', {
      json: { advertiserId: ids.advertiser, from: day, to: day, confirm: true },
    });
    expect(again.status).toBe(409);
    const billed = await admin.client.request(
      `/api/admin/network/conversions?from=${day}&to=${day}&advertiserId=${ids.advertiser}&billed=yes`,
    );
    expect(billed.body.rows).toHaveLength(2);
    expect(billed.body.rows[0].invoice.number).toBe(`${PREFIX}-${YEAR}-0007`);
    const pdf = await fetch(`${BASE_URL}/api/admin/network/invoices/${ids.inv1}/pdf`, {
      headers: { cookie: finance.client.cookieHeader(), 'x-forwarded-for': finance.client.ip },
    });
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
    // The advertiser sees it, and downloads only its own
    const theirs = await advertiser.client.request('/api/advertiser/invoices');
    expect(theirs.body.invoices.map((i: { number: string }) => i.number)).toEqual([`${PREFIX}-${YEAR}-0007`]);
    const own = await fetch(`${BASE_URL}/api/advertiser/invoices/${ids.inv1}`, {
      headers: { cookie: advertiser.client.cookieHeader(), 'x-forwarded-for': advertiser.client.ip },
    });
    expect(own.headers.get('content-type')).toBe('application/pdf');
    expect((await advertiser.client.request(`/api/advertiser/invoices/nope${tag}`)).status).toBe(404);
  });

  it('a refund after billing is taken back on the next invoice; numbers never skip', async () => {
    const day = new Date().toISOString().slice(0, 10);
    await send([
      {
        type: 'REFUND',
        id: `rf-${tag}-1`,
        occurred_at: new Date().toISOString(),
        trader: { id: `tr-${tag}-1` },
        order_id: `p-${tag}-1`,
        amount_cents: 25_000,
        currency: 'USD',
      },
    ]);
    const refunded = await prisma.networkConversion.findUniqueOrThrow({ where: { eventId: ids.ftd1 } });
    const back = refunded.advertiserReversedCents;
    expect(back).toBeGreaterThan(0);
    // Only the refund to bill: nothing to issue, it waits for the next invoice
    const alone = await admin.client.request('/api/admin/network/invoices', {
      json: { advertiserId: ids.advertiser, from: day, to: day },
    });
    expect(alone.body.preview.totalCents).toBe(-back);
    expect(
      (
        await admin.client.request('/api/admin/network/invoices', {
          json: { advertiserId: ids.advertiser, from: day, to: day, confirm: true },
        })
      ).status,
    ).toBe(409);
    await trader(2);
    const next = await admin.client.request('/api/admin/network/invoices', {
      json: { advertiserId: ids.advertiser, from: day, to: day },
    });
    expect(next.body.preview.totalCents).toBe(10_500 - back);
    expect(next.body.preview.lines.map((l: { label: string }) => l.label)).toContain(
      'Refunds on results billed before',
    );
    const issued = await admin.client.request('/api/admin/network/invoices', {
      json: { advertiserId: ids.advertiser, from: day, to: day, confirm: true },
    });
    expect(issued.body.number).toBe(`${PREFIX}-${YEAR}-0008`);
    ids.inv2 = issued.body.id;
  });

  it('cancels only the latest unpaid invoice, takes payments up to what is open', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const old = await admin.client.request(`/api/admin/network/invoices/${ids.inv1}`, {
      method: 'PATCH',
      json: { action: 'void', reason: 'test' },
    });
    expect(old.status).toBe(409);
    const cancel = await admin.client.request(`/api/admin/network/invoices/${ids.inv2}`, {
      method: 'PATCH',
      json: { action: 'void', reason: `Wrong period ${MARK}` },
    });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    // Its results and the refund are billed again, under the next number
    const reissued = await admin.client.request('/api/admin/network/invoices', {
      json: { advertiserId: ids.advertiser, from: day, to: day, confirm: true },
    });
    expect(reissued.body.number).toBe(`${PREFIX}-${YEAR}-0009`);
    const inv3 = await prisma.advertiserInvoice.findUniqueOrThrow({ where: { id: reissued.body.id } });
    const inv2 = await prisma.advertiserInvoice.findUniqueOrThrow({ where: { id: ids.inv2 } });
    expect(inv3.totalCents).toBe(inv2.totalCents);
    expect(inv2).toMatchObject({ status: 'VOID', voidReason: `Wrong period ${MARK}` });

    const pay = (amount: number) =>
      admin.client.request(`/api/admin/network/invoices/${inv3.id}/payments`, {
        json: { amount, receivedAt: day, reference: `wire ${MARK}` },
      });
    const part = await pay(50);
    expect(part.body.status).toBe('ISSUED');
    expect((await pay(inv3.totalCents / 100)).status).toBe(409);
    const rest = await pay((inv3.totalCents - 5_000) / 100);
    expect(rest.body.status).toBe('PAID');
    const paidVoid = await admin.client.request(`/api/admin/network/invoices/${inv3.id}`, {
      method: 'PATCH',
      json: { action: 'void', reason: 'test' },
    });
    expect(paidVoid.status).toBe(409);
    const list = await admin.client.request(`/api/admin/network/invoices?advertiserId=${ids.advertiser}`);
    expect(list.body.totals).toMatchObject({
      billedCents: 10_500 + inv3.totalCents,
      paidCents: inv3.totalCents,
      openCents: 10_500,
    });
    const theirs = await advertiser.client.request('/api/advertiser/invoices');
    expect(
      theirs.body.invoices.find((i: { number: string }) => i.number === `${PREFIX}-${YEAR}-0009`),
    ).toMatchObject({
      status: 'PAID',
    });
  });
});
