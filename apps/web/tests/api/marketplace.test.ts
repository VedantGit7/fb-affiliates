/**
 * The public partner marketplace through the running app (P4 step 4.14, MKP-1). Done when only
 * what staff have published is visible without signing in: the directory, each page, the JSON,
 * the sitemap and the pictures. Staff's settings are checked, audited and permission-gated, and
 * each one is changed here and seen where it is used (texts per language, order, categories,
 * filters, addresses, texts for search engines). A signed-in partner applies to an offer or joins
 * a brand with one click, without a second sign-up.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
const B2 = `mkp${run}`;
type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
let finance: Staff;
const visitor = new TestClient();
const pc = new TestClient();
let partner: Awaited<ReturnType<typeof createTestUser>>;
let advertiserId = '';
const offers: Record<string, string> = {};
const listings: Record<string, string> = {};
let before: { settings: unknown; languages: string[] } = { settings: null, languages: [] };

const slug = (n: string) => `${n}-${run}`;
const texts = (title: string, over: Record<string, Record<string, string>> = {}) => ({
  title: { en: title, es: `${title} (es)` },
  summary: { en: `About ${title}` },
  ...over,
});
const settingsBody = (over: Record<string, unknown> = {}) => ({
  published: true,
  texts: {
    title: { en: `Partner with us ${run}`, es: `Asóciate ${run}` },
    intro: { en: 'Earn on every challenge.' },
    seoTitle: { en: `Partners SEO ${run}` },
    seoDescription: { en: `Find offers ${run}` },
  },
  categories: [
    { key: 'prop', label: { en: 'Prop firms', es: 'Firmas' } },
    { key: 'crypto', label: { en: 'Crypto' } },
  ],
  filters: ['search', 'kind', 'category'],
  ...over,
});
const listingBody = (over: Record<string, unknown>) => ({
  kind: 'offer',
  offerId: null,
  targetBrandId: null,
  slug: slug('x'),
  published: true,
  texts: texts('X'),
  categories: [],
  showCountries: true,
  ...over,
});
const page = (path: string, client = visitor) => client.request(path, { headers: { accept: 'text/html' } });
/** The slugs of this run's listings a visitor sees, in order; the status when not 200 */
const shown = async (q = ''): Promise<string[] & { status?: number }> => {
  const r = await visitor.request(`/api/marketplace${q}`);
  if (r.status !== 200) return Object.assign([], { status: r.status });
  return (r.body.listings as { slug: string }[]).map((l) => l.slug).filter((s) => s.endsWith(run));
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

beforeAll(async () => {
  [admin, analyst, finance] = await Promise.all([
    signInStaff(),
    signInStaff('analyst'),
    signInStaff('finance'),
  ]);
  partner = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  expect((await pc.signIn(partner.email, partner.password)).status).toBe(200);
  const s = await prisma.marketplaceSettings.findUnique({ where: { brandId: DEFAULT_BRAND_ID } });
  const b = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
  before = { settings: s, languages: b.portalLanguages };
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['es'] } });
  const made = await admin.client.request('/api/admin/brands', {
    json: { id: B2, name: `Sister brand ${run}`, baseCurrency: 'EUR' },
  });
  expect(made.status).toBe(200);
  expect(
    (
      await admin.client.request(`/api/admin/brands/${B2}`, {
        method: 'PATCH',
        json: { joinFromOtherBrands: 'apply' },
      })
    ).status,
  ).toBe(200);
  advertiserId = (await prisma.advertiser.create({ data: { name: `Mkp adv ${run}`, status: 'active' } })).id;
  const offer = async (name: string, data: Record<string, unknown>) =>
    (
      await prisma.offer.create({
        data: {
          advertiserId,
          name: `${name} ${run}`,
          status: 'ACTIVE',
          visibility: 'PUBLIC',
          joining: 'REVIEW',
          ...data,
        },
      })
    ).id;
  offers.review = await offer('Review', { countries: ['ES', 'MX'] });
  offers.open = await offer('Open', { joining: 'OPEN' });
  offers.questions = await offer('Questions', {
    questions: [{ key: 'site', label: { en: 'Your site' }, type: 'text', required: true }],
  });
  offers.private = await offer('Private', { visibility: 'PRIVATE' });
  offers.paused = await offer('Paused', { status: 'PAUSED' });
  offers.draft = await offer('Draft', { joining: 'OPEN' });
  offers.spare = await offer('Spare', {});
}, 60_000);

afterAll(async () => {
  await prisma.marketplaceListing.deleteMany({ where: { slug: { endsWith: run } } });
  const s = before.settings as Record<string, unknown> | null;
  if (s)
    await prisma.marketplaceSettings.update({
      where: { brandId: DEFAULT_BRAND_ID },
      data: {
        published: s.published as boolean,
        texts: s.texts as object,
        categories: s.categories as object,
        filters: s.filters as string[],
        imageKey: (s.imageKey as string | null) ?? null,
        imageType: (s.imageType as string | null) ?? null,
      },
    });
  else await prisma.marketplaceSettings.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: before.languages } });
  const ids = Object.values(offers);
  await prisma.offerAccess.deleteMany({ where: { offerId: { in: ids } } });
  await prisma.offerApplication.deleteMany({ where: { offerId: { in: ids } } });
  await prisma.offer.deleteMany({ where: { id: { in: ids } } });
  await prisma.advertiser.deleteMany({ where: { id: advertiserId } });
  await prisma.notification.deleteMany({ where: { brandId: B2 } });
  await prisma.affiliate.deleteMany({ where: { brandId: B2 } });
  await cleanup();
  await prisma.integrityCheck.deleteMany({ where: { brandId: B2 } });
  await prisma.businessUnit.deleteMany({ where: { brandId: B2 } });
  await prisma.brand.delete({ where: { id: B2 } }).catch((e) => console.warn('brand left behind', e));
}, 60_000);

describe('the public partner marketplace (MKP-1)', () => {
  it('staff settings are permission-gated, checked and audited', async () => {
    expect((await finance.client.request('/api/admin/marketplace')).status).toBe(403);
    const seen = await analyst.client.request('/api/admin/marketplace');
    expect(seen.status).toBe(200);
    expect(seen.body.canManage).toBe(false);
    expect(
      (await analyst.client.request('/api/admin/marketplace', { method: 'PUT', json: settingsBody() }))
        .status,
    ).toBe(403);
    expect((await visitor.request('/api/admin/marketplace')).status).toBe(401);

    // Unpublished first: listings made now must stay out of sight
    const off = await admin.client.request('/api/admin/marketplace', {
      method: 'PUT',
      json: settingsBody({ published: false }),
    });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    const bad = async (json: unknown, status = 400) => {
      const r = await admin.client.request('/api/admin/marketplace/listings', { json });
      expect(r.status, JSON.stringify(r.body)).toBe(status);
      return r.body.error as string;
    };
    expect(await bad(listingBody({ offerId: offers.review, slug: 'Not Valid' }))).toMatch(/lower-case/);
    expect(await bad(listingBody({ offerId: offers.review, slug: 'picture' }))).toMatch(
      /taken by the directory/,
    );
    expect(await bad(listingBody({ offerId: offers.review, categories: ['nope'] }))).toMatch(
      /no category nope/,
    );
    expect(await bad(listingBody({ offerId: offers.review, texts: { title: { en: '' } } }))).toMatch(
      /title in English/,
    );
    expect(
      await bad(
        listingBody({ offerId: offers.review, texts: texts('T', { seoTitle: { en: 'x'.repeat(71) } }) }),
      ),
    ).toMatch(/at most 70/);
    expect(await bad(listingBody({ kind: 'brand', targetBrandId: DEFAULT_BRAND_ID }))).toMatch(/belongs to/);

    const make = async (name: string, over: Record<string, unknown>) => {
      const r = await admin.client.request('/api/admin/marketplace/listings', {
        json: listingBody({ slug: slug(name), texts: texts(`${name} title ${run}`), ...over }),
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      listings[name] = r.body.id;
    };
    await make('review', { offerId: offers.review, categories: ['prop'] });
    await make('sister', { kind: 'brand', targetBrandId: B2, categories: ['prop', 'crypto'] });
    await make('open', { offerId: offers.open, categories: ['crypto'] });
    await make('questions', { offerId: offers.questions });
    await make('private', { offerId: offers.private });
    await make('paused', { offerId: offers.paused });
    await make('draft', { offerId: offers.draft, published: false });
    // The same offer twice, or an address twice
    expect(await bad(listingBody({ offerId: offers.review, slug: slug('again') }), 409)).toMatch(
      /listed already/,
    );
    expect(await bad(listingBody({ offerId: offers.spare, slug: slug('review') }), 409)).toMatch(/address/);

    const audit = await prisma.auditLog.findMany({
      where: { action: { startsWith: 'marketplace.' }, createdAt: { gte: new Date(Date.now() - 120_000) } },
      select: { action: true },
    });
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['marketplace.settings_changed', 'marketplace.listing_created']),
    );
  });

  it('nothing is visible without signing in until staff publish it', async () => {
    expect((await shown()).status).toBe(404);
    expect((await page('/partners')).status).toBe(404);
    expect((await page(`/partners/${slug('review')}`)).status).toBe(404);
    expect((await visitor.request(`/api/marketplace/${slug('review')}`)).status).toBe(404);
    expect((await visitor.request('/sitemap.xml')).body).not.toContain(slug('review'));
  });

  it('once published: only published, live listings, in staff’s order and language', async () => {
    expect(
      (await admin.client.request('/api/admin/marketplace', { method: 'PUT', json: settingsBody() })).status,
    ).toBe(200);
    // A draft, a private offer and a paused one are never shown; staff see why
    expect(await shown()).toEqual([slug('review'), slug('sister'), slug('open'), slug('questions')]);
    const staff = await admin.client.request('/api/admin/marketplace');
    const hidden = Object.fromEntries(
      (staff.body.listings as { slug: string; hidden: string | null }[]).map((l) => [l.slug, l.hidden]),
    );
    expect(hidden[slug('private')]).toMatch(/private/);
    expect(hidden[slug('paused')]).toMatch(/not active/);
    expect(hidden[slug('review')]).toBeNull();
    for (const s of ['private', 'paused']) {
      expect((await page(`/partners/${slug(s)}`)).status).toBe(404);
      expect((await visitor.request(`/api/marketplace/${slug(s)}`)).status).toBe(404);
    }

    // Staff's order
    const ids = (staff.body.listings as { id: string }[]).map((l) => l.id);
    const order = [listings.sister, ...ids.filter((i) => i !== listings.sister)];
    expect(
      (
        await admin.client.request('/api/admin/marketplace/listings/order', {
          method: 'PUT',
          json: { ids: order },
        })
      ).status,
    ).toBe(200);
    expect((await shown())[0]).toBe(slug('sister'));
    expect(
      (
        await admin.client.request('/api/admin/marketplace/listings/order', {
          method: 'PUT',
          json: { ids: [order[0]] },
        })
      ).status,
    ).toBe(400);

    // The visitor's language: Spanish where staff wrote it, else English
    const es = await visitor.request('/api/marketplace?lang=es');
    expect(es.body.title).toBe(`Asóciate ${run}`);
    expect(es.body.intro).toBe('Earn on every challenge.');
    expect(es.body.categories).toContainEqual({ key: 'prop', label: 'Firmas' });
    const card = (es.body.listings as { slug: string; title: string; summary: string }[]).find(
      (l) => l.slug === slug('review'),
    );
    expect(card?.title).toBe(`review title ${run} (es)`);
    expect(card?.summary).toBe(`About review title ${run}`);

    // Filters: only those staff show work
    expect(await shown('?kind=brand')).toEqual([slug('sister')]);
    expect(await shown('?category=crypto')).toEqual([slug('sister'), slug('open')]);
    expect(await shown(`?q=questions`)).toEqual([slug('questions')]);
    // Country is not shown: asking for it changes nothing
    expect((await shown('?country=FR')).length).toBe(4);
    const filters = settingsBody({ filters: ['country'] });
    await admin.client.request('/api/admin/marketplace', { method: 'PUT', json: filters });
    expect(await shown('?country=FR')).toEqual([slug('open'), slug('questions')]);
    expect(await shown('?kind=brand')).toHaveLength(4);
    await admin.client.request('/api/admin/marketplace', { method: 'PUT', json: settingsBody() });

    // A category staff remove leaves the listings that had it
    await admin.client.request('/api/admin/marketplace', {
      method: 'PUT',
      json: settingsBody({ categories: [{ key: 'prop', label: { en: 'Prop firms' } }] }),
    });
    expect(
      (await prisma.marketplaceListing.findUniqueOrThrow({ where: { id: listings.open } })).categories,
    ).toEqual([]);
    await admin.client.request('/api/admin/marketplace', { method: 'PUT', json: settingsBody() });

    // An advertiser that stops being active takes its offers off
    await prisma.advertiser.update({ where: { id: advertiserId }, data: { status: 'paused' } });
    expect(await shown()).toEqual([slug('sister')]);
    await prisma.advertiser.update({ where: { id: advertiserId }, data: { status: 'active' } });
  });

  it('pages for search engines: staff’s titles, descriptions, addresses and the sitemap', async () => {
    const dir = await page('/partners');
    expect(dir.status).toBe(200);
    expect(dir.body).toContain(`<title>Partners SEO ${run}</title>`);
    expect(dir.body).toContain(`content="Find offers ${run}"`);
    expect(dir.body).toMatch(/<link rel="canonical" href="[^"]+\/partners"/);
    expect(dir.body).toContain(`Partner with us ${run}`);
    expect(dir.body).toContain(`/partners/${slug('review')}`);
    expect(dir.body).not.toContain(slug('private'));

    // Staff change the page's texts and address: the new ones are used, the old address is gone
    const change = await admin.client.request(`/api/admin/marketplace/listings/${listings.review}`, {
      method: 'PUT',
      json: listingBody({
        offerId: offers.review,
        slug: slug('funded-review'),
        categories: ['prop'],
        texts: texts(`Review page ${run}`, {
          body: { en: 'First paragraph.\n\nSecond paragraph.' },
          seoTitle: { en: `Review SEO ${run}` },
          seoDescription: { en: `Review description ${run}` },
        }),
      }),
    });
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    expect((await page(`/partners/${slug('review')}`)).status).toBe(404);
    const one = await page(`/partners/${slug('funded-review')}`);
    expect(one.status).toBe(200);
    expect(one.body).toContain(`<title>Review SEO ${run}</title>`);
    expect(one.body).toContain(`content="Review description ${run}"`);
    expect(one.body).toContain('Second paragraph.');
    expect(one.body).toContain('ES, MX');
    expect(one.body).toMatch(
      new RegExp(`<link rel="canonical" href="[^"]+/partners/${slug('funded-review')}"`),
    );
    // Hiding the countries
    await admin.client.request(`/api/admin/marketplace/listings/${listings.review}`, {
      method: 'PUT',
      json: listingBody({
        offerId: offers.review,
        slug: slug('funded-review'),
        showCountries: false,
        texts: texts(`Review page ${run}`),
      }),
    });
    expect((await page(`/partners/${slug('funded-review')}`)).body).not.toContain('ES, MX');

    const map = (await visitor.request('/sitemap.xml')).body as string;
    expect(map).toContain(`/partners/${slug('funded-review')}`);
    expect(map).toContain(`/partners/${slug('sister')}`);
    expect(map).not.toContain(slug('private'));
    expect(map).not.toContain(slug('draft'));
    const robots = (await visitor.request('/robots.txt')).body as string;
    expect(robots).toMatch(/Allow: \/partners/);
    expect(robots).toMatch(/Disallow: \/admin/);
    expect(robots).toMatch(/Sitemap: .+\/sitemap\.xml/);
    expect(robots).not.toContain('refferq');
  });

  it('pictures are served only while what shows them is published', async () => {
    const form = new FormData();
    form.set('file', new Blob([PNG], { type: 'image/png' }), 'p.png');
    const up = await admin.client.request(`/api/admin/marketplace/listings/${listings.sister}/picture`, {
      method: 'PUT',
      form,
    });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const pic = await fetch(`${BASE_URL}/partners/picture/${listings.sister}`);
    expect(pic.status).toBe(200);
    expect(pic.headers.get('content-type')).toBe('image/png');
    expect((await visitor.request(`/api/marketplace/${slug('sister')}`)).body.listing.picture).toBe(
      `/partners/picture/${listings.sister}`,
    );
    // A hidden listing's picture is not served
    expect((await fetch(`${BASE_URL}/partners/picture/${listings.private}`)).status).toBe(404);
    await admin.client.request('/api/admin/marketplace', {
      method: 'PUT',
      json: settingsBody({ published: false }),
    });
    expect((await fetch(`${BASE_URL}/partners/picture/${listings.sister}`)).status).toBe(404);
    await admin.client.request('/api/admin/marketplace', { method: 'PUT', json: settingsBody() });
    expect(
      (
        await admin.client.request(`/api/admin/marketplace/listings/${listings.sister}/picture`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(200);
    expect((await fetch(`${BASE_URL}/partners/picture/${listings.sister}`)).status).toBe(404);
  });

  it('a signed-in partner applies or joins with one click; a visitor is asked to sign up', async () => {
    const one = (s: string, client = pc) =>
      client.request(`/api/affiliate/marketplace/${slug(s)}`, { json: {} });
    // A visitor sees sign-up and sign-in, and cannot apply
    expect((await page(`/partners/${slug('funded-review')}`)).body).toContain('Become a partner');
    expect((await one('funded-review', visitor)).status).toBe(401);

    expect((await page(`/partners/${slug('funded-review')}`, pc)).body).toContain('Apply with one click');
    const applied = await one('funded-review');
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);
    expect(applied.body.applied).toBe('PENDING');
    const app = await prisma.offerApplication.findUniqueOrThrow({
      where: { offerId_affiliateId: { offerId: offers.review, affiliateId: partner.affiliate!.id } },
    });
    expect(app.status).toBe('PENDING');
    expect((await one('funded-review')).status).toBe(409);
    expect((await page(`/partners/${slug('funded-review')}`, pc)).body).toContain(
      'Your request is waiting for an answer',
    );

    // An open offer needs no request; one with questions is answered in the portal
    expect((await one('open')).status).toBe(400);
    expect((await page(`/partners/${slug('open')}`, pc)).body).toContain(
      'Every partner may promote this offer.',
    );
    expect((await one('questions')).status).toBe(409);
    expect((await page(`/partners/${slug('questions')}`, pc)).body).toContain('Answer in the portal');
    // Hidden listings cannot be applied to
    expect((await one('private')).status).toBe(404);

    // Joining the sister brand: one click, the partner's own account, no second sign-up
    expect((await page(`/partners/${slug('sister')}`, pc)).body).toContain(
      `Join Sister brand ${run} with one click`,
    );
    const joined = await one('sister');
    expect(joined.status, JSON.stringify(joined.body)).toBe(201);
    expect(joined.body.joined).toBe('PENDING');
    const there = await prisma.affiliate.findFirstOrThrow({
      where: { userId: partner.user.id, brandId: B2 },
    });
    expect(there.status).toBe('PENDING');
    expect((await one('sister')).status).toBe(409);
    expect((await page(`/partners/${slug('sister')}`, pc)).body).toContain('is waiting for an answer');
  });
});
