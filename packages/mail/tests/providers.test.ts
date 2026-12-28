/**
 * Email services in order (step 5.8) against the real database: daily and monthly limits counted
 * before sending, switching to the next service when one is used up or fails, waiting when all are
 * used up, and a refused recipient not tried elsewhere. The services are stand-ins: nothing is sent.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@fb/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  deliverEmail,
  encryptMailCredentials,
  type MailMessage,
  providerUsage,
  queueEmail,
  sendWithProviders,
} from '../src';
import type { ConnectFn, ProviderRow } from '../src/providers';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const brandId = `mailsvc-${run}`;
const NOW = new Date('2027-03-10T12:00:00Z');

/** What each stand-in service does with the next email, by service name */
const behaviour = new Map<string, 'ok' | Error>();
const sent: { service: string; msg: { from?: string; to: unknown } }[] = [];
const smtpError = (fields: Record<string, unknown>) =>
  Object.assign(new Error(String(fields.response)), fields);
const connect: ConnectFn = (p: ProviderRow) => ({
  // biome-ignore lint/suspicious/noExplicitAny: the stand-in returns what nodemailer would
  sendMail: (async (msg: any) => {
    const b = behaviour.get(p.name) ?? 'ok';
    if (b !== 'ok') throw b;
    sent.push({ service: p.name, msg });
    return { messageId: `<${sent.length}@${p.name}>` };
  }) as never,
});
const msg = (to = `someone.${run}@example.com`): MailMessage => ({
  to,
  from: '"Funded Beyond Partners" <partners@fb.test>',
  subject: 'Hello',
  html: '<p>Hello</p>',
});
const opts = (now = NOW) => ({ brandId, now, connect, fallback: false });

async function service(name: string, position: number, extra: Record<string, unknown> = {}) {
  const p = await prisma.mailProvider.create({
    data: {
      brandId,
      name,
      preset: 'smtp',
      host: `${name}.test`,
      port: 587,
      position,
      enabled: true,
      ...extra,
    },
  });
  await prisma.mailProvider.update({
    where: { id: p.id },
    data: { credentialsEncrypted: encryptMailCredentials(p.id, { user: 'u', password: 'p' }) },
  });
  return p;
}

beforeAll(async () => {
  await prisma.brand.create({ data: { id: brandId, name: `Email services ${run}` } });
});
beforeEach(async () => {
  behaviour.clear();
  sent.length = 0;
  await prisma.mailProvider.deleteMany({ where: { brandId } });
});
afterAll(async () => {
  await prisma.emailMessage.deleteMany({ where: { brandId } });
  await prisma.mailProvider.deleteMany({ where: { brandId } });
  await prisma.brand.delete({ where: { id: brandId } });
  await prisma.$disconnect();
});

describe('email services in order (step 5.8)', () => {
  it('sends through the first service, and goes to the next when its daily limit is reached', async () => {
    const first = await service('alpha', 0, { dailyLimit: 2 });
    await service('beta', 1);
    for (let i = 0; i < 3; i++) expect((await sendWithProviders(prisma, msg(), opts())).ok).toBe(true);
    expect(sent.map((s) => s.service)).toEqual(['alpha', 'alpha', 'beta']);
    const [u] = await providerUsage(prisma, [first.id], NOW);
    expect(u).toMatchObject({ today: 2, month: 2 });
    // Paused until the next day (UTC), then it sends again
    const paused = await prisma.mailProvider.findUniqueOrThrow({ where: { id: first.id } });
    expect(paused.pausedUntil?.toISOString()).toBe('2027-03-11T00:00:00.000Z');
    expect(paused.pauseReason).toBe('Used up: 2 emails today');
    sent.length = 0;
    const r = await sendWithProviders(prisma, msg(), opts(new Date('2027-03-11T00:05:00Z')));
    expect(r).toMatchObject({ ok: true, transport: 'provider:alpha' });
    expect(sent[0]?.service).toBe('alpha');
  });

  it('sends from the installation’s sender when neither the brand nor the service has one', async () => {
    // Found on staging: Brevo refuses an email without a sender (451 Invalid from); the test email
    // and every brand on the installation's sender reached the service with none
    const before = process.env.EMAIL_FROM;
    process.env.EMAIL_FROM = 'Funded Beyond Partners (staging) <partners@mail.fb.test>';
    try {
      await service('Plain', 0);
      const { from: _none, ...bare } = msg();
      expect((await sendWithProviders(prisma, bare, opts())).ok).toBe(true);
      expect(sent[0]?.msg.from).toBe('Funded Beyond Partners (staging) <partners@mail.fb.test>');
      // A service with its own address keeps the installation's name
      await service('Own', 1, { fromEmail: 'own@mail.fb.test', position: -1 });
      expect((await sendWithProviders(prisma, bare, opts())).ok).toBe(true);
      expect(sent[1]?.msg.from).toBe('"Funded Beyond Partners (staging)" <own@mail.fb.test>');
    } finally {
      if (before === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = before;
    }
  });

  it('never passes the daily limit when many emails are sent at once', async () => {
    const first = await service('alpha', 0, { dailyLimit: 5 });
    await service('beta', 1);
    await Promise.all(Array.from({ length: 12 }, () => sendWithProviders(prisma, msg(), opts())));
    expect(sent.filter((s) => s.service === 'alpha')).toHaveLength(5);
    expect(sent.filter((s) => s.service === 'beta')).toHaveLength(7);
    expect((await providerUsage(prisma, [first.id], NOW))[0]?.today).toBe(5);
  });

  it('keeps to the monthly limit, and pauses the service until the next month', async () => {
    const first = await service('alpha', 0, { monthlyLimit: 3 });
    await service('beta', 1);
    await prisma.mailProviderUsage.create({
      data: { providerId: first.id, day: new Date('2027-03-02T00:00:00Z'), sent: 3 },
    });
    await sendWithProviders(prisma, msg(), opts());
    expect(sent.map((s) => s.service)).toEqual(['beta']);
    const p = await prisma.mailProvider.findUniqueOrThrow({ where: { id: first.id } });
    expect(p.pausedUntil?.toISOString()).toBe('2027-04-01T00:00:00.000Z');
  });

  it('moves on when a service says its quota is used up, or cannot be reached, and gives the count back', async () => {
    const a = await service('alpha', 0);
    const b = await service('beta', 1);
    await service('gamma', 2);
    behaviour.set(
      'alpha',
      smtpError({ responseCode: 451, response: '451 4.7.1 Daily sending quota exceeded' }),
    );
    behaviour.set('beta', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' }));
    const r = await sendWithProviders(prisma, msg(), opts());
    expect(r).toMatchObject({ ok: true, transport: 'provider:gamma' });
    const [pa, pb] = await Promise.all([
      prisma.mailProvider.findUniqueOrThrow({ where: { id: a.id } }),
      prisma.mailProvider.findUniqueOrThrow({ where: { id: b.id } }),
    ]);
    expect(pa.pausedUntil?.toISOString()).toBe('2027-03-11T00:00:00.000Z');
    expect(pa.lastError).toContain('quota');
    // Failing: skipped for 5 minutes
    expect(pb.pausedUntil?.getTime()).toBe(NOW.getTime() + 5 * 60_000);
    expect(pb.pauseReason).toBe('The service failed');
    const usage = await providerUsage(prisma, [a.id, b.id], NOW);
    expect(usage.map((u) => [u.today, u.failedToday])).toEqual([
      [0, 1],
      [0, 1],
    ]);
    // A wrong sign-in is skipped for an hour
    await prisma.mailProvider.updateMany({
      where: { brandId },
      data: { pausedUntil: null, pauseReason: null },
    });
    behaviour.clear();
    behaviour.set(
      'alpha',
      smtpError({ code: 'EAUTH', responseCode: 535, response: '535 Authentication failed' }),
    );
    await sendWithProviders(prisma, msg(), opts());
    const auth = await prisma.mailProvider.findUniqueOrThrow({ where: { id: a.id } });
    expect(auth.pauseReason).toBe('The service refused the sign-in');
    expect(auth.pausedUntil?.getTime()).toBe(NOW.getTime() + 60 * 60_000);
  });

  it('does not try a refused recipient elsewhere', async () => {
    await service('alpha', 0);
    await service('beta', 1);
    behaviour.set(
      'alpha',
      smtpError({
        code: 'EENVELOPE',
        responseCode: 550,
        command: 'RCPT TO',
        response: '550 5.1.1 User unknown',
      }),
    );
    const r = await sendWithProviders(prisma, msg(), opts());
    expect(r).toMatchObject({ ok: false, final: true });
    expect(sent).toHaveLength(0);
  });

  it('waits for the first service to start again when every one is used up, without counting a try', async () => {
    await service('alpha', 0, { dailyLimit: 1 });
    await service('beta', 1, { monthlyLimit: 1 });
    expect((await sendWithProviders(prisma, msg(), opts())).ok).toBe(true);
    expect((await sendWithProviders(prisma, msg(), opts())).ok).toBe(true);
    const r = await sendWithProviders(prisma, msg(), opts());
    expect(r.ok).toBe(false);
    expect(r.deferUntil?.toISOString()).toBe('2027-03-11T00:00:00.000Z');

    // In the outbox: still queued for then, and the wait is not a try
    const id = await queueEmail(prisma, {
      kind: 'payment_sent',
      to: `news.${run}@example.com`,
      brandId,
      data: {},
      now: NOW,
    });
    expect(id).toBeTruthy();
    // The outbox's own sender: the brand's services (all used up, so nothing is tried), then the
    // server's mail settings, which this test server leaves out
    const saved = { SMTP_HOST: process.env.SMTP_HOST, RESEND_API_KEY: process.env.RESEND_API_KEY };
    delete process.env.SMTP_HOST;
    delete process.env.RESEND_API_KEY;
    const d = await deliverEmail(prisma, id, { now: NOW }).finally(() => {
      for (const [k, v] of Object.entries(saved))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    });
    expect(d?.status).toBe('QUEUED');
    const row = await prisma.emailMessage.findUniqueOrThrow({ where: { id: id as string } });
    expect(row.attempts).toBe(0);
    expect(row.nextAttemptAt?.toISOString()).toBe('2027-03-11T00:00:00.000Z');
  });

  it('uses the service’s own sender address with the brand’s name, and a paused service only when tested', async () => {
    const p = await service('alpha', 0, { fromEmail: 'noreply@mail.fb.test' });
    await sendWithProviders(prisma, msg(), opts());
    expect(sent[0]?.msg.from).toBe('"Funded Beyond Partners" <noreply@mail.fb.test>');
    await prisma.mailProvider.update({
      where: { id: p.id },
      data: {
        enabled: false,
        pausedUntil: new Date(NOW.getTime() + 60_000),
        pauseReason: 'The service failed',
      },
    });
    // The test button tries it anyway
    expect((await sendWithProviders(prisma, msg(), { ...opts(), onlyId: p.id })).ok).toBe(true);
  });
});
