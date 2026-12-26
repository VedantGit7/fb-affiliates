/**
 * Languages of the portal, emails and the Telegram bot (SET-6, step 3.11) through the running app:
 * what staff switch on, which language each person gets, and that English stays the way back.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { emailWording, queueEmail } from '@fb/mail';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, signupFields, trackUser } from '../helpers/db';
import { SIM_URL, uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const API = '/api/admin/portal-languages';
const SETTINGS = '/api/notifications/settings';
let admin: Awaited<ReturnType<typeof signInStaff>>;
let before: { portalLanguages: string[]; telegramBot: Prisma.JsonValue };
const turnOn = (...languages: string[]) => admin.client.request(API, { method: 'PUT', json: { languages } });
const lang = (html: string) => /<html[^>]* lang="([^"]+)"/.exec(html)?.[1];

async function partner(locale = 'en') {
  const p = await createTestUser({ role: 'AFFILIATE', prefix: 'lang' });
  await prisma.user.update({ where: { id: p.user.id }, data: { locale } });
  const client = new TestClient();
  expect((await client.signIn(p.email, p.password)).status).toBe(200);
  return { ...p, client };
}

beforeAll(async () => {
  before = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { portalLanguages: true, telegramBot: true },
  });
  admin = await signInStaff('super_admin');
});
afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: {
      portalLanguages: before.portalLanguages,
      telegramBot: (before.telegramBot ?? {}) as Prisma.InputJsonValue,
    },
  });
  await cleanup();
});

describe('switching languages on', () => {
  it('needs the settings permission and a language that has a translation', async () => {
    const analyst = await signInStaff('analyst');
    expect((await analyst.client.request(API, { method: 'PUT', json: { languages: ['es'] } })).status).toBe(
      403,
    );
    for (const l of ['en', 'de', 'xx', '__proto__']) expect((await turnOn(l)).status, l).toBe(400);
    const r = await turnOn('es', 'es');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.languages).toMatchObject([{ code: 'es', label: 'Español', on: true }]);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'portal_languages.update', actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ after: ['es'] });
  });
});

describe('before sign-in', () => {
  const page = (headers: Record<string, string>) => new TestClient().request('/login', { headers });
  it('a page is in the browser’s language when it is on, or the one picked', async () => {
    await turnOn('es');
    const es = await page({ 'accept-language': 'es-MX,es;q=0.9,en;q=0.5' });
    expect(lang(es.body)).toBe('es');
    expect(es.body).toContain('¿Olvidaste tu contraseña?');
    expect(lang((await page({ 'accept-language': 'fr,en;q=0.5' })).body)).toBe('en');
    const picked = { 'accept-language': 'es', cookie: 'fb_lang=en' };
    expect(lang((await page(picked)).body)).toBe('en');
    expect(lang((await page({ 'accept-language': 'en', cookie: 'fb_lang=es' })).body)).toBe('es');
    // Nonsense in the cookie changes nothing
    const odd = await page({ 'accept-language': 'en', cookie: 'fb_lang=%22%3E%3Cscript%3E' });
    expect(lang(odd.body)).toBe('en');
  });

  it('is English for everybody while nothing else is on', async () => {
    await turnOn();
    const r = await page({ 'accept-language': 'es', cookie: 'fb_lang=es' });
    expect(lang(r.body)).toBe('en');
    expect(r.body).toContain('Forgot password?');
    await turnOn('es');
  });

  it('a new partner keeps the language they signed up in, emails included', async () => {
    const email = uniqueEmail('lang-reg');
    const r = await new TestClient().request('/api/auth/register', {
      json: {
        name: 'Lucía Prueba',
        email,
        password: `P-${randomBytes(12).toString('base64url')}`,
        ...(await signupFields()),
      },
      headers: { cookie: 'fb_lang=es', 'accept-language': 'en' },
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const u = await prisma.user.findUniqueOrThrow({ where: { email } });
    trackUser(u.id);
    expect(u.locale).toBe('es');
    await expect
      .poll(async () => (await prisma.emailMessage.findFirst({ where: { toEmail: email } }))?.subject, {
        timeout: 10_000,
      })
      .toMatch(/correo|solicitud/i);
  });
});

describe('a signed-in partner', () => {
  it('has the portal in the language of their account, whatever the browser says', async () => {
    const p = await partner('es');
    const r = await p.client.request('/affiliate', { headers: { 'accept-language': 'en' } });
    expect(r.status).toBe(200);
    expect(lang(r.body)).toBe('es');
    const set = (locale: string) => p.client.request(SETTINGS, { method: 'PUT', json: { locale } });
    expect((await set('xx')).status).toBe(400);
    expect((await set('en')).status).toBe(200);
    expect(lang((await p.client.request('/affiliate', { headers: { 'accept-language': 'es' } })).body)).toBe(
      'en',
    );
  });

  it('staff see English, in the back office and signed in as a partner', async () => {
    const p = await partner('es');
    const s = await signInStaff('super_admin');
    await prisma.user.update({ where: { id: s.user.id }, data: { locale: 'es' } });
    const es = { headers: { 'accept-language': 'es', cookie: `${s.client.cookieHeader()}; fb_lang=es` } };
    expect(lang((await s.client.request('/admin', es)).body)).toBe('en');
    const start = await s.client.request('/api/auth/impersonation/start', {
      json: { affiliateId: p.affiliate?.id, readOnly: true },
    });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    expect(lang((await s.client.request('/affiliate')).body)).toBe('en');
  });
});

describe('emails', () => {
  const data = { amountCents: 12_300, currency: 'USD', reason: null };
  const subject = async (p: Awaited<ReturnType<typeof partner>>) => {
    const id = await queueEmail(prisma, {
      kind: 'payment_on_hold',
      to: p.email,
      userId: p.user.id,
      affiliateId: p.affiliate?.id,
      data,
    });
    expect(id).toBeTruthy();
    const last = { where: { userId: p.user.id }, orderBy: { createdAt: 'desc' as const } };
    return {
      mail: (await prisma.emailMessage.findFirstOrThrow(last)).subject,
      notice: (await prisma.notification.findFirstOrThrow(last)).title,
    };
  };

  it('and the notice in the portal are in the partner’s language while it is on', async () => {
    const p = await partner('es');
    expect(await subject(p)).toMatchObject({ mail: expect.stringContaining('está retenido') });
    expect((await subject(p)).notice).toMatch(/retenido/);
    await turnOn();
    expect((await subject(p)).mail).toBe('Your Funded Beyond payment is on hold');
    await turnOn('es');
  });

  it('staff wording in the language wins; their English wording does not replace the translation', async () => {
    const kind = 'payment_failed';
    const url = `/api/admin/emails/templates/${kind}`;
    const put = (locale: string, text: string) =>
      admin.client.request(url, { method: 'PUT', json: { locale, subject: text } });
    const kept = await prisma.emailTemplate.findMany({ where: { brandId: DEFAULT_BRAND_ID, kind } });
    await prisma.emailTemplate.deleteMany({ where: { brandId: DEFAULT_BRAND_ID, kind } });
    try {
      expect((await put('en', 'Our own English')).status).toBe(200);
      const word = async (l: string) => {
        const w = await emailWording(prisma, kind, l);
        return [w.locale, w.override?.subject ?? null];
      };
      expect(await word('en')).toEqual(['en', 'Our own English']);
      expect(await word('es')).toEqual(['es', null]);
      // No translation: the English wording staff wrote
      expect(await word('de')).toEqual(['en', 'Our own English']);
      expect((await put('es', 'Nuestro texto')).status).toBe(200);
      expect(await word('es')).toEqual(['es', 'Nuestro texto']);
    } finally {
      await prisma.emailTemplate.deleteMany({ where: { brandId: DEFAULT_BRAND_ID, kind } });
      for (const k of kept) await prisma.emailTemplate.create({ data: k });
    }
  });
});

describe('the Telegram bot', () => {
  const token = `${1_000_000 + Math.floor(Math.random() * 8_000_000)}:${randomBytes(26).toString('base64url')}`;
  const chat = () => 10_000_000 + Math.floor(Math.random() * 1e9);
  const sim = async (path: string, json?: object) => {
    const r = await fetch(`${SIM_URL}/telegram/_sim/${path}`, {
      ...(json && {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(json),
      }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: the simulator's answers
    return (await r.json()) as any;
  };
  const say = async (chatId: number, text: string, language?: string) =>
    (await sim('message', { token, chatId, text, language })).reply as string;
  const menu = async () =>
    (await sim('log')).bots.find((x: { id: string }) => x.id === token.split(':')[0]).commands;

  it('answers partners in their language and strangers in their Telegram’s; so is its menu', async () => {
    await turnOn('es');
    const r = await admin.client.request('/api/admin/telegram-bot', {
      method: 'PUT',
      json: { enabled: true, token },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = await partner('es');
    const c = chat();
    const link = await p.client.request('/api/notifications/telegram', { method: 'POST' });
    const code = new URL(link.body.url).searchParams.get('start');
    expect(await say(c, `/start ${code}`, 'en')).toContain('Conectado');
    expect(await say(c, '/balance')).not.toMatch(/\b(the|your|hold)\b/i);
    expect(await say(c, '/today')).not.toMatch(/\b(the|your|clicks)\b/i);
    expect(await say(c, '/help')).not.toMatch(/\b(the|your|balance and)\b/i);
    expect(await say(chat(), '/balance', 'es-AR')).toMatch(/conect/i);
    expect(await say(chat(), '/balance', 'de')).toContain('To connect it');

    expect((await menu()).es[0].description).toMatch(/saldo/i);
    expect((await menu())[''][0].description).toMatch(/balance/i);
    await turnOn();
    expect((await menu()).es).toBeUndefined();
    expect(await say(c, '/help')).toMatch(/\byour\b/i);
    await admin.client.request('/api/admin/telegram-bot', { method: 'PUT', json: { enabled: false } });
  });
});
