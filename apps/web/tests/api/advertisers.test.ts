/**
 * Network mode (P4 step 4.10, NET-1, NET-2, NET-4, NET-5) against the running system: the web
 * app, the tracker and the Events API.
 *
 * Done when every sale's margin adds up (advertiser amount = partner amount + overrides +
 * margin), and partners never see the advertiser amount. Also: every list and amount is edited
 * on its screen's API and seen where it is used (statuses, fields, categories, goals, payouts,
 * caps, landing pages and link patterns), changes are audited, and the permissions hold.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { setMaster } from '@fb/engine';
import { signEventsRequest } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { API_URL, TRACKER_URL } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const tag = randomBytes(3).toString('hex');
const MARK = `ZQN${tag.toUpperCase()}`;
// What the advertiser pays for a first deposit: a number nothing else has
const ADV = 913.37;
const ADV_CENTS = 91_337;

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let partner: Awaited<ReturnType<typeof createTestUser>> & { client: TestClient };
let master: Awaited<ReturnType<typeof createTestUser>>;
const ids: Record<string, string> = {};
let secret = '';
let savedLists: { advertiserStatuses: unknown; advertiserFields: unknown } | null = null;
const planIds: string[] = [];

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
  const results = (await r.json()).results as { id: string; status: string; error?: string }[];
  // The API answers with the sender's IDs; ours are found by the connection and that ID
  return Promise.all(
    results.map(async (x) => ({
      ...x,
      event_id: (
        await prisma.platformEvent.findFirstOrThrow({
          where: { connectorId: ids.connector as string, externalId: x.id },
          select: { id: true },
        })
      ).id,
    })),
  );
};

/** A visitor clicks the partner's offer link; returns the click ID the advertiser receives */
async function offerClick(lang = 'es-ES,es;q=0.9') {
  const r = await fetch(`${TRACKER_URL}/o/${ids.offer}/${partner.affiliate?.referralCode}?s1=${tag}`, {
    redirect: 'manual',
    headers: {
      'accept-language': lang,
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/141.0 Safari/537.36',
    },
  });
  expect(r.status).toBe(302);
  return new URL(r.headers.get('location') as string);
}

const conversionOf = (eventId: string) => prisma.networkConversion.findUniqueOrThrow({ where: { eventId } });
const addsUp = (c: Awaited<ReturnType<typeof conversionOf>>) =>
  expect(c.advertiserCents - c.advertiserReversedCents).toBe(
    c.partnerCents - c.partnerReversedCents + (c.overrideCents - c.overrideReversedCents) + c.marginCents,
  );

/**
 * Fast test traffic from one address is held for review (FRD rules): staff approve it in the
 * review queue, which shows what it would pay the partner. Returns that amount, or null when the
 * result was not held.
 */
async function approveIfHeld(eventId: string) {
  const review = await prisma.fraudReview.findUnique({ where: { eventId } });
  if (!review || review.status !== 'PENDING') return null;
  const list = await admin.client.request(`/api/admin/fraud/reviews?affiliateId=${partner.affiliate?.id}`);
  const earns = list.body.reviews.find((r: { id: string }) => r.id === review.id)?.earnsCents ?? null;
  const ok = await admin.client.request('/api/admin/fraud/reviews', {
    json: { ids: [review.id], decision: 'APPROVED' },
  });
  expect(ok.status).toBe(200);
  return earns as number | null;
}

beforeAll(async () => {
  admin = await signInStaff('super_admin');
  const row = await prisma.networkSettings.findUnique({ where: { brandId: 'fb' } });
  savedLists = row
    ? { advertiserStatuses: row.advertiserStatuses, advertiserFields: row.advertiserFields }
    : null;
  const p = await createTestUser({ role: 'AFFILIATE', prefix: 'net-p' });
  partner = { ...p, client: new TestClient() };
  expect((await partner.client.signIn(p.email, p.password)).status).toBe(200);
  master = await createTestUser({ role: 'AFFILIATE', prefix: 'net-m' });
  // The master's plan pays 10% on their subs' commissions (MT-2)
  const plan = await prisma.commissionPlan.create({
    data: {
      name: `Net master ${tag}`,
      type: 'CPA',
      cpaCents: 100,
      overrides: { basis: 'COMMISSION', levels: ['10'] },
    },
  });
  planIds.push(plan.id);
  await prisma.planAssignment.create({
    data: {
      planId: plan.id,
      affiliateId: master.affiliate?.id as string,
      effectiveFrom: new Date('2026-01-01'),
    },
  });
  await prisma.$transaction((tx) =>
    setMaster(tx, {
      affiliateId: partner.affiliate?.id as string,
      masterId: master.affiliate?.id as string,
      reason: 'test',
    }),
  );
}, 60_000);

afterAll(async () => {
  const connectors = ids.connector ? [ids.connector] : [];
  await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
  await prisma.commission.deleteMany({
    where: {
      affiliateId: { in: [partner?.affiliate?.id, master?.affiliate?.id].filter(Boolean) as string[] },
    },
  });
  if (ids.advertiser) {
    await prisma.click.deleteMany({ where: { offer: { advertiserId: ids.advertiser } } });
    await prisma.offer.deleteMany({ where: { advertiserId: ids.advertiser } });
    await prisma.connector.deleteMany({ where: { advertiserId: ids.advertiser } });
    await prisma.trader.deleteMany({
      where: { platform: `adv_${ids.advertiser.toLowerCase()}`.slice(0, 32) },
    });
    await prisma.advertiser.deleteMany({ where: { id: ids.advertiser } });
  }
  await prisma.offerCategory.deleteMany({ where: { name: { contains: MARK } } });
  if (savedLists)
    await prisma.networkSettings.update({ where: { brandId: 'fb' }, data: savedLists as never });
  else await prisma.networkSettings.deleteMany({ where: { brandId: 'fb' } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: planIds } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: planIds } } });
  await cleanup();
}, 60_000);

describe('the network, set up on its screens (editable)', () => {
  it('keeps the brand’s own statuses, fields and categories', async () => {
    const put = await admin.client.request('/api/admin/network/settings', {
      method: 'PUT',
      json: {
        advertiserStatuses: [
          { key: 'live', label: 'Live', active: true },
          { key: 'hold', label: 'On hold', active: false },
        ],
        advertiserFields: [
          { key: 'tax_id', label: `Tax ID ${MARK}`, type: 'text', required: true },
          {
            key: 'terms',
            label: 'Payment terms',
            type: 'select',
            options: ['NET15', 'NET30'],
            required: false,
          },
        ],
      },
    });
    expect(put.status).toBe(200);
    // Refused: no status that sends results; a list field without choices
    const none = await admin.client.request('/api/admin/network/settings', {
      method: 'PUT',
      json: { advertiserStatuses: [{ key: 'x', label: 'X', active: false }], advertiserFields: [] },
    });
    expect(none.status).toBe(400);
    const list = await admin.client.request('/api/admin/network');
    expect(list.body.statuses.map((s: { label: string }) => s.label)).toEqual(['Live', 'On hold']);
    expect(list.body.fields[0].label).toBe(`Tax ID ${MARK}`);

    const cat = await admin.client.request('/api/admin/network/categories', {
      json: { name: `Prop ${MARK}` },
    });
    expect(cat.status).toBe(201);
    ids.category = cat.body.category.id;
    expect(
      (await admin.client.request('/api/admin/network/categories', { json: { name: `prop ${MARK}` } }))
        .status,
    ).toBe(409);
  });

  it('adds an advertiser with its own fields, caps, contacts and connection', async () => {
    const missing = await admin.client.request('/api/admin/network/advertisers', {
      json: { name: `Adv ${MARK}`, status: 'live', customFields: {} },
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe(`Tax ID ${MARK} is required`);
    const made = await admin.client.request('/api/admin/network/advertisers', {
      json: { name: `Adv ${MARK}`, status: 'live', customFields: { tax_id: 'B123', terms: 'NET30' } },
    });
    expect(made.status).toBe(201);
    ids.advertiser = made.body.advertiser.id;
    const bad = await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}`, {
      method: 'PATCH',
      json: { name: `Adv ${MARK}`, status: 'nope', customFields: { tax_id: 'B123' } },
    });
    expect(bad.status).toBe(400);
    const patched = await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}`, {
      method: 'PATCH',
      json: {
        name: `Adv ${MARK}`,
        companyName: `${MARK} S.L.`,
        status: 'live',
        customFields: { tax_id: 'B123', terms: 'NET15' },
        monthlyCap: 100,
      },
    });
    expect(patched.body.changed).toEqual(
      expect.arrayContaining(['companyName', 'customFields', 'monthlyCap']),
    );
    const contact = await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}/contacts`, {
      json: { name: 'Ana', email: 'ana@adv.example', isPrimary: true },
    });
    expect(contact.status).toBe(201);
    const conn = await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}/connector`, {
      method: 'POST',
    });
    expect(conn.status).toBe(201);
    ids.connector = conn.body.connector.id;
    secret = conn.body.signingSecret;
    expect(secret).toMatch(/^fbsk_/);
    // Turned on in Integrations; the secret is never shown again
    expect(
      (
        await admin.client.request(`/api/admin/integrations/${ids.connector}`, {
          method: 'PATCH',
          json: { status: 'ACTIVE' },
        })
      ).status,
    ).toBe(200);
    const detail = await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}`);
    expect(JSON.stringify(detail.body)).not.toContain(secret);
    expect(detail.body.advertiser).toMatchObject({
      customFields: { tax_id: 'B123', terms: 'NET15' },
      monthlyCap: 100,
      contacts: [{ name: 'Ana', isPrimary: true }],
      connectors: [{ id: ids.connector, status: 'ACTIVE' }],
    });
  });

  it('adds an offer with landing pages, a link pattern, countries and goals', async () => {
    const made = await admin.client.request('/api/admin/network/offers', {
      json: {
        name: `Offer ${MARK}`,
        advertiserId: ids.advertiser,
        categoryId: ids.category,
        status: 'PAUSED',
        visibility: 'PUBLIC',
      },
    });
    expect(made.status).toBe(201);
    ids.offer = made.body.offer.id;
    // Open to every partner (new offers ask partners to request first, step 4.11)
    const open = await admin.client.request(`/api/admin/network/offers/${ids.offer}/marketplace`, {
      method: 'PATCH',
      json: { joining: 'OPEN', portalTexts: {}, shows: {}, questions: [] },
    });
    expect(open.status).toBe(200);
    const badPattern = await admin.client.request(`/api/admin/network/offers/${ids.offer}`, {
      method: 'PATCH',
      json: {
        name: `Offer ${MARK}`,
        advertiserId: ids.advertiser,
        status: 'ACTIVE',
        visibility: 'PUBLIC',
        linkPattern: '{landing}?x={secret}',
      },
    });
    expect(badPattern.status).toBe(400);
    const patched = await admin.client.request(`/api/admin/network/offers/${ids.offer}`, {
      method: 'PATCH',
      json: {
        name: `Offer ${MARK}`,
        advertiserId: ids.advertiser,
        categoryId: ids.category,
        status: 'ACTIVE',
        visibility: 'PUBLIC',
        countries: [],
        linkPattern: '{landing}?cid={click_id}&sub={sub1}',
        landingPages: [
          { language: 'default', url: 'https://adv.example/en' },
          { language: 'es', url: 'https://adv.example/es' },
        ],
      },
    });
    expect(patched.status).toBe(200);
    for (const g of [
      {
        key: 'reg',
        name: 'Registration',
        eventType: 'SIGNUP',
        firstOnly: true,
        advertiserType: 'FIXED',
        advertiserValue: 5,
        partnerType: 'FIXED',
        partnerValue: 3,
      },
      {
        key: 'ftd',
        name: 'First deposit',
        eventType: 'PURCHASE',
        firstOnly: true,
        advertiserType: 'FIXED',
        advertiserValue: ADV,
        partnerType: 'FIXED',
        partnerValue: 400,
      },
    ]) {
      const r = await admin.client.request(`/api/admin/network/offers/${ids.offer}/goals`, { json: g });
      expect(r.status).toBe(201);
      ids[`goal_${g.key}`] = r.body.goal.id;
    }
    // A percentage needs a sale amount
    const pct = await admin.client.request(`/api/admin/network/offers/${ids.offer}/goals`, {
      json: {
        key: 'pct',
        name: 'Pct',
        eventType: 'SIGNUP',
        firstOnly: true,
        advertiserType: 'PERCENT',
        advertiserValue: 5,
        partnerType: 'FIXED',
        partnerValue: 1,
      },
    });
    expect(pct.status).toBe(400);
    // The category is renamed on its screen: the offer list shows the new name
    await admin.client.request(`/api/admin/network/categories/${ids.category}`, {
      method: 'PATCH',
      json: { name: `Prop trading ${MARK}` },
    });
    const list = await admin.client.request('/api/admin/network');
    expect(list.body.offers.find((o: { id: string }) => o.id === ids.offer).category.name).toBe(
      `Prop trading ${MARK}`,
    );
  });
});

describe('results and the margin (done when)', () => {
  it('a click, the advertiser’s results, and every amount adds up', async () => {
    const to = await offerClick();
    expect(`${to.origin}${to.pathname}`).toBe('https://adv.example/es');
    expect(to.searchParams.get('sub')).toBe(tag);
    const clickId = to.searchParams.get('cid') as string;
    const trader = `tr-${tag}-1`;
    const [reg] = await send([
      {
        type: 'SIGNUP',
        id: `su-${tag}-1`,
        occurred_at: new Date().toISOString(),
        trader: { id: trader },
        click_id: clickId,
      },
    ]);
    expect(reg?.status).toBe('PROCESSED');
    const [ftd] = await send([
      {
        type: 'PURCHASE',
        id: `p-${tag}-1`,
        occurred_at: new Date().toISOString(),
        trader: { id: trader },
        amount_cents: 200_000,
        currency: 'USD',
        offer: { goal: 'ftd' },
      },
    ]);
    await approveIfHeld((reg as { event_id: string }).event_id);
    // The review queue shows what the first deposit pays the partner: the goal, not the plan
    const held = await approveIfHeld((ftd as { event_id: string }).event_id);
    if (held != null) expect(held).toBe(40_000);
    const r = await conversionOf((reg as { event_id: string }).event_id);
    expect(r).toMatchObject({ advertiserCents: 500, partnerCents: 300, overrideCents: 30, marginCents: 170 });
    const f = await conversionOf((ftd as { event_id: string }).event_id);
    expect(f).toMatchObject({
      advertiserCents: ADV_CENTS,
      partnerCents: 40_000,
      overrideCents: 4_000,
      marginCents: 47_337,
    });
    addsUp(r);
    addsUp(f);
    ids.ftdEvent = (ftd as { event_id: string }).event_id;

    // A refund of half the sale takes back half of everything
    await send([
      {
        type: 'REFUND',
        id: `rf-${tag}-1`,
        occurred_at: new Date().toISOString(),
        trader: { id: trader },
        order_id: `p-${tag}-1`,
        amount_cents: 100_000,
        currency: 'USD',
      },
    ]);
    const half = await conversionOf(ids.ftdEvent);
    expect(half).toMatchObject({
      advertiserReversedCents: 45_669,
      partnerReversedCents: 20_000,
      overrideReversedCents: 2_000,
    });
    addsUp(half);

    // The staff report shows the same money, and its totals add up
    const rep = await admin.client.request(`/api/admin/network/conversions?offerId=${ids.offer}`);
    expect(rep.status).toBe(200);
    const t = rep.body.totals;
    expect(t.results).toBe(2);
    expect(t.advertiserCents).toBe(t.partnerCents + t.overrideCents + t.marginCents);
  });

  it('a changed payout, status or cap is used for the next result, and audited', async () => {
    const g = await admin.client.request(`/api/admin/network/goals/${ids.goal_reg}`, {
      method: 'PATCH',
      json: {
        key: 'reg',
        name: 'Registration',
        eventType: 'SIGNUP',
        firstOnly: true,
        advertiserType: 'FIXED',
        advertiserValue: 6,
        partnerType: 'FIXED',
        partnerValue: 4,
      },
    });
    expect(g.status).toBe(200);
    const signup = async (n: number) => {
      const c = (await offerClick()).searchParams.get('cid');
      const [x] = await send([
        {
          type: 'SIGNUP',
          id: `su-${tag}-${n}`,
          occurred_at: new Date().toISOString(),
          trader: { id: `tr-${tag}-${n}` },
          click_id: c,
        },
      ]);
      await approveIfHeld((x as { event_id: string }).event_id);
      return conversionOf((x as { event_id: string }).event_id);
    };
    expect(await signup(2)).toMatchObject({
      status: 'APPROVED',
      advertiserCents: 600,
      partnerCents: 400,
      overrideCents: 40,
    });
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'network.goal.update', objectId: ids.goal_reg },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ before: { partnerValue: 3 }, after: { partnerValue: 4 } });

    // The advertiser put on hold: results are not taken, with the status's own name
    await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}`, {
      method: 'PATCH',
      json: { name: `Adv ${MARK}`, status: 'hold', customFields: { tax_id: 'B123' } },
    });
    // While it is on hold its offer link sends visitors to the fallback page
    const held = await fetch(`${TRACKER_URL}/o/${ids.offer}/${partner.affiliate?.referralCode}`, {
      redirect: 'manual',
    });
    expect(held.status).toBe(404);
    // A result that still comes in is refused, named by the status's own label
    await admin.client.request('/api/admin/network/settings', {
      method: 'PUT',
      json: {
        advertiserStatuses: [
          { key: 'live', label: 'Live', active: true },
          { key: 'hold', label: `Paused by us ${MARK}`, active: false },
        ],
        advertiserFields: [{ key: 'tax_id', label: `Tax ID ${MARK}`, type: 'text', required: true }],
      },
    });
    const click = await prisma.click.create({
      data: { affiliateId: partner.affiliate?.id as string, offerId: ids.offer },
    });
    const [late] = await send([
      {
        type: 'SIGNUP',
        id: `su-${tag}-3`,
        occurred_at: new Date().toISOString(),
        trader: { id: `tr-${tag}-3` },
        click_id: click.id,
      },
    ]);
    await approveIfHeld((late as { event_id: string }).event_id);
    expect(await conversionOf((late as { event_id: string }).event_id)).toMatchObject({
      status: 'REFUSED',
      note: `the advertiser is Paused by us ${MARK}`,
      advertiserCents: 0,
      partnerCents: 0,
    });
    // A status in use cannot be removed
    const drop = await admin.client.request('/api/admin/network/settings', {
      method: 'PUT',
      json: { advertiserStatuses: [{ key: 'live', label: 'Live', active: true }], advertiserFields: [] },
    });
    expect(drop.status).toBe(409);
    await admin.client.request(`/api/admin/network/advertisers/${ids.advertiser}`, {
      method: 'PATCH',
      json: { name: `Adv ${MARK}`, status: 'live', customFields: { tax_id: 'B123' } },
    });
    // A cap of the offer: the day's results are already over it
    await admin.client.request(`/api/admin/network/offers/${ids.offer}`, {
      method: 'PATCH',
      json: {
        name: `Offer ${MARK}`,
        advertiserId: ids.advertiser,
        status: 'ACTIVE',
        visibility: 'PUBLIC',
        dailyCap: 2,
      },
    });
    const capped = await fetch(`${TRACKER_URL}/o/${ids.offer}/${partner.affiliate?.referralCode}`, {
      redirect: 'manual',
    });
    expect(capped.status).toBe(404);
    const [over] = await send([
      {
        type: 'SIGNUP',
        id: `su-${tag}-4`,
        occurred_at: new Date().toISOString(),
        trader: { id: `tr-${tag}-4` },
        click_id: click.id,
      },
    ]);
    await approveIfHeld((over as { event_id: string }).event_id);
    expect(await conversionOf((over as { event_id: string }).event_id)).toMatchObject({ status: 'OVER_CAP' });
  });
});

// ─── Partners never see the advertiser's amount (done when) ───────────────

const apiDir = join(__dirname, '../../src/app/api');
const dirname = (p: string) => p.replace(/[\\/][^\\/]+$/, '');
function routes(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routes(p));
    else if (
      name === 'route.ts' &&
      /export (async )?function GET|export const GET/.test(readFileSync(p, 'utf8'))
    )
      out.push(`/api/${relative(apiDir, dirname(p)).replaceAll('\\', '/')}`);
  }
  return out;
}

describe('what partners see', () => {
  it('their own payout, never what the advertiser pays or the margin', async () => {
    const list = routes(join(apiDir, 'affiliate')).filter((r) => !/\/stream$|\/live$/.test(r));
    const fill = (r: string) =>
      /\[/.test(r)
        ? [ids.offer, ids.advertiser, ids.ftdEvent].map((id) =>
            r.replace(/\[[^\]]+\]/g, encodeURIComponent(id as string)),
          )
        : [r];
    const urls = list.flatMap(fill);
    const secretNumbers = [String(ADV_CENTS), '913.37', '913,37', '47337', '473.37', '473,37', '45669'];
    const leaks: string[] = [];
    for (let i = 0; i < urls.length; i += 8)
      await Promise.all(
        urls.slice(i, i + 8).map(async (u) => {
          const r = await partner.client.request(u);
          const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
          if (secretNumbers.some((n) => text.includes(n))) leaks.push(`${r.status} ${u}`);
        }),
      );
    expect(list.length).toBeGreaterThan(40);
    expect(leaks).toEqual([]);
    // Their own commission is there: the goal's payout, and nothing of the advertiser's
    const own = await prisma.commission.findFirstOrThrow({ where: { eventId: ids.ftdEvent, tierLevel: 0 } });
    expect(own).toMatchObject({ kind: 'NETWORK', amountCents: 40_000 });
    expect(JSON.stringify(own.calc)).not.toContain(String(ADV));
    // The network screens are staff only
    expect((await partner.client.request('/api/admin/network')).status).toBeGreaterThanOrEqual(401);
    expect((await partner.client.request('/api/admin/network/conversions')).status).toBeGreaterThanOrEqual(
      401,
    );
  }, 300_000);
});

describe('who may do what', () => {
  it('managers change the network, finance and analysts only look', async () => {
    const manager = await signInStaff('affiliate_manager');
    const finance = await signInStaff('finance');
    const analyst = await signInStaff('analyst');
    for (const s of [manager, finance, analyst])
      expect((await s.client.request('/api/admin/network')).status).toBe(200);
    const rename = { name: `Prop trading ${MARK}`, sortOrder: 1 };
    expect(
      (
        await manager.client.request(`/api/admin/network/categories/${ids.category}`, {
          method: 'PATCH',
          json: rename,
        })
      ).status,
    ).toBe(200);
    for (const s of [finance, analyst])
      expect(
        (
          await s.client.request(`/api/admin/network/categories/${ids.category}`, {
            method: 'PATCH',
            json: rename,
          })
        ).status,
      ).toBe(403);
  });
});
