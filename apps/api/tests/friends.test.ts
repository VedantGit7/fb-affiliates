/**
 * The refer-a-friend widget (BEY-15) against the real database. The programme of the shared brand is
 * switched on for these tests and put back afterwards.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import { encryptCredentials, friendLinkKey, newWidgetKey } from '@fb/ingest';
import { signEventsRequest } from '@fb/platforms';
import { signFriendLink, signWidgetToken } from '@fb/shared/friend-tokens';
import { EXAMPLE_RULES } from '@fb/shared/friends';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, limitsFromEnv } from '../src/app';

const prisma = createPrismaClient();
const quiet = { warn: () => {}, error: console.error };
const app = createApp({ prisma, log: quiet });
const run = randomBytes(4).toString('hex');
const PLATFORM = `raf_${run}`;
const SITE = 'https://app.example.test';
const brandId = DEFAULT_BRAND_ID;
let before: Awaited<ReturnType<typeof prisma.friendProgram.findUnique>>;
let languages: string[] = [];
let rulesId = '';
let key = '';
const inviter = `inv-${run}`;

const exp = () => Math.floor(Date.now() / 1000) + 600;
const token = (sub: string, extra = {}) => signWidgetToken({ sub, exp: exp(), ...extra }, key);
const view = (t: string | null, headers: Record<string, string> = {}) =>
  app.request('/friends/view', {
    method: 'POST',
    headers: { ...(t && { authorization: `Bearer ${t}` }), ...headers },
  });
// biome-ignore lint/suspicious/noExplicitAny: test responses
const json = (res: Response): Promise<any> => res.json();

beforeAll(async () => {
  before = await prisma.friendProgram.findUnique({ where: { brandId } });
  languages = (await prisma.brand.findUniqueOrThrow({ where: { id: brandId } })).portalLanguages;
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: ['es'] } });
  key = await newWidgetKey(prisma, brandId);
  await prisma.friendProgram.update({
    where: { brandId },
    data: { enabled: true, settings: { traderPlatform: PLATFORM, sites: [SITE] } },
  });
  const top = await prisma.friendRulesVersion.aggregate({ where: { brandId }, _max: { version: true } });
  const rules = await prisma.friendRulesVersion.create({
    data: {
      brandId,
      version: (top._max.version ?? 0) + 1,
      effectiveFrom: new Date('2020-01-01'),
      rules: EXAMPLE_RULES as object,
    },
  });
  rulesId = rules.id;
  await prisma.trader.create({
    data: { platform: PLATFORM, externalId: inviter, firstPurchaseAt: new Date('2026-01-01') },
  });
});
afterAll(async () => {
  const traders = { trader: { platform: PLATFORM } };
  await prisma.friendReward.deleteMany({ where: traders });
  await prisma.platformEvent.deleteMany({ where: traders });
  await prisma.trader.deleteMany({ where: { platform: PLATFORM } });
  await prisma.connector.deleteMany({ where: { name: PLATFORM } });
  await prisma.friendRulesVersion.delete({ where: { id: rulesId } });
  if (before) {
    const { brandId: _, settings, fraud, look, ...rest } = before;
    await prisma.friendProgram.update({
      where: { brandId },
      data: { ...rest, settings: settings as object, fraud: fraud as object, look: look as object },
    });
  } else await prisma.friendProgram.delete({ where: { brandId } });
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: languages } });
  await prisma.$disconnect();
});

describe('the widget for the website', () => {
  it('serves the loader to any site and the frame only to ours', async () => {
    const js = await app.request('/friends/widget.js');
    expect(js.headers.get('content-type')).toContain('javascript');
    expect(js.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    new Function(await js.text()); // parses

    const page = await app.request('/friends/widget');
    const csp = page.headers.get('content-security-policy') ?? '';
    expect(csp).toMatch(new RegExp(`frame-ancestors ${SITE}( |$)`));
    expect(csp).toContain("default-src 'none'");
    // Partners' sites frame it, so the blanket no-framing header of step 5.2 is not sent
    expect(page.headers.get('x-frame-options')).toBeNull();
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1] as string;
    const html = await page.text();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('shows a trader’s own view for the website’s signature, in their language', async () => {
    const res = await view(token(inviter, { lang: 'es' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const d = await json(res);
    expect(d.language).toBe('es');
    expect(d.html).toContain('Invita a un amigo');
    expect(d.css).toContain('.fbw');
    const member = await prisma.friendMember.findFirstOrThrow({ where: { trader: { externalId: inviter } } });
    expect(d.html).toContain(`/f/${member.code}`);
  });

  it('shows nobody’s view without it, and says it in words', async () => {
    const good = token(inviter);
    const [head, , sig] = good.split('.');
    const other = Buffer.from(JSON.stringify({ sub: 'someone-else', exp: exp() })).toString('base64url');
    for (const t of [
      null,
      'abc',
      `${head}.${other}.${sig}`,
      signWidgetToken({ sub: inviter, exp: exp() }, 'x'),
    ]) {
      const res = await view(t, { 'accept-language': 'es-ES,es' });
      expect(res.status).toBe(401);
      const d = await json(res);
      expect(d.error).toBe('unauthorized');
      expect(d.html).toContain('Recárgala');
      expect(d.html).not.toContain('/f/');
    }
    const old = await view(signWidgetToken({ sub: inviter, exp: 1_000 }, key));
    expect((await json(old)).error).toBe('expired');
  });

  it('gives the same as data, to our own pages too', async () => {
    const res = await app.request('/friends/me', {
      headers: { authorization: `Bearer ${token(inviter)}`, origin: SITE },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(await json(res)).toMatchObject({
      status: 'ok',
      wait_days: 14,
      totals: { friends: 0, bought: 0, waiting: 0, given: 0 },
      offers: [{ products: [], mine: { kind: 'DISCOUNT', percent: 20 } }],
    });
    const preflight = (origin: string) =>
      app.request('/friends/me', { method: 'OPTIONS', headers: { origin } });
    expect((await preflight(SITE)).headers.get('access-control-allow-headers')).toBe('Authorization');
    expect((await preflight('https://evil.test')).headers.get('access-control-allow-origin')).toBeNull();
    expect((await app.request('/friends/me')).status).toBe(401);
    const doc = await json(await app.request('/openapi.json'));
    expect(doc.paths['/friends/me'].get.security).toEqual([{ widgetToken: [] }]);
  });

  it('turns an address away that keeps failing', async () => {
    const limited = createApp({
      prisma,
      log: quiet,
      limits: { ...limitsFromEnv({} as NodeJS.ProcessEnv), failuresPerIpPerMinute: 2 },
    });
    // Its own documentation range: api.test.ts draws from 198.51.100.x, and the limit is per address
    const ip = `203.0.113.${1 + Math.floor(Math.random() * 250)}`;
    const ask = () =>
      limited.request('/friends/view', { method: 'POST', headers: { authorization: 'Bearer x' } }, {
        incoming: { socket: { remoteAddress: ip } },
      } as never);
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await ask()).status);
    expect(codes.slice(0, 2)).toEqual([401, 401]);
    expect(codes[3]).toBe(429);
  });
});

describe('the Events API', () => {
  it('takes the signed value or a typed code with a sign-up', async () => {
    const secret = randomBytes(32).toString('base64url');
    const c = await prisma.connector.create({
      data: {
        platform: 'events_api',
        name: PLATFORM,
        environment: 'SIMULATOR',
        status: 'ACTIVE',
        settings: { traderPlatform: PLATFORM },
      },
    });
    await prisma.connector.update({
      where: { id: c.id },
      data: { credentialsEncrypted: encryptCredentials(c.id, { signingSecret: secret }) },
    });
    const member = await prisma.friendMember.findFirstOrThrow({ where: { trader: { externalId: inviter } } });
    const friendToken = signFriendLink(member.code, new Date(), await friendLinkKey(prisma, brandId));
    const signup = (id: string, extra: object) => ({
      type: 'SIGNUP',
      id: `${id}-${run}`,
      occurred_at: new Date().toISOString(),
      trader: { id: `${id}-${run}` },
      ...extra,
    });
    const raw = JSON.stringify({
      events: [
        signup('link', { friend_token: friendToken }),
        signup('key', { attribution_key: `fbp_friend=${encodeURIComponent(friendToken)}` }),
        signup('typed', { friend_code: member.code }),
      ],
    });
    // traderPlatform must be a known platform for the connector; unknown ones are the Events API's own
    const res = await app.request('/v1/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fb-connector': c.id,
        'x-fb-signature': signEventsRequest(raw, secret),
      },
      body: raw,
    });
    expect(res.status).toBe(200);
    const rows = await prisma.friendReferral.findMany({
      where: { memberId: member.id },
      orderBy: { number: 'asc' },
      include: { trader: true },
    });
    expect(rows.map((r) => [r.trader.externalId, r.status, r.via])).toEqual([
      [`link-${run}`, 'JOINED', 'LINK'],
      [`key-${run}`, 'JOINED', 'LINK'],
      [`typed-${run}`, 'JOINED', 'CODE'],
    ]);
    await prisma.platformEvent.deleteMany({ where: { connectorId: c.id } });
    await prisma.trader.deleteMany({ where: { id: { in: rows.map((r) => r.traderId) } } });
  });
});
