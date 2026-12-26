/**
 * The email outbox and the shared rate limiter against the real database (SPEC COMM-1, SEC-6).
 * Sending uses a fake sender, so nothing leaves the machine.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, hitRateLimit, peekRateLimit, pruneRateLimits } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deliverDueEmails,
  deliverEmail,
  EMAIL_MAX_ATTEMPTS,
  type MailMessage,
  queueEmail,
  resendEmail,
  sendEmailNow,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const users: string[] = [];
let partner = { id: '', userId: '', email: '' };

const outbox: MailMessage[] = [];
const ok = async (m: MailMessage) => {
  outbox.push(m);
  return { ok: true, transport: 'smtp' as const, messageId: `<${outbox.length}@test>` };
};
const down = async () => ({ ok: false, transport: 'smtp' as const, error: 'connection refused' });

beforeAll(async () => {
  const email = `mail.${run}@fb.test`;
  const user = await prisma.user.create({
    data: { email, name: 'Mail Test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `ML${run.toUpperCase()}`,
      notificationPrefs: { new_trader: false },
    },
  });
  partner = { id: a.id, userId: user.id, email };
});

afterAll(async () => {
  await prisma.emailMessage.deleteMany({
    where: { OR: [{ userId: { in: users } }, { toEmail: { contains: run } }] },
  });
  await prisma.rateLimitEntry.deleteMany({ where: { endpoint: { startsWith: `t_${run}` } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

const base = () => ({ to: partner.email, userId: partner.userId, affiliateId: partner.id });

describe('outbox', () => {
  it('queues an email once per dedupe key and sends it with its stored data', async () => {
    const key = `test:${run}:1`;
    const id = await queueEmail(prisma, {
      ...base(),
      kind: 'payment_sent',
      data: { amountCents: 12_345 },
      dedupeKey: key,
    });
    expect(id).toBeTruthy();
    expect(await queueEmail(prisma, { ...base(), kind: 'payment_sent', dedupeKey: key })).toBeNull();

    const r = await deliverEmail(prisma, id, { send: ok });
    expect(r?.status).toBe('SENT');
    const m = await prisma.emailMessage.findUniqueOrThrow({ where: { id: id as string } });
    expect(m).toMatchObject({ status: 'SENT', attempts: 1, transport: 'smtp', error: null });
    expect(outbox.at(-1)?.subject).toContain('$123.45');
    // Sending again does nothing: it is no longer queued
    expect(await deliverEmail(prisma, id, { send: ok })).toBeNull();
  });

  it('keeps an email the partner turned off as SKIPPED, and never queues security emails', async () => {
    const id = await queueEmail(prisma, { ...base(), kind: 'new_trader' });
    expect(await prisma.emailMessage.findUniqueOrThrow({ where: { id: id as string } })).toMatchObject({
      status: 'SKIPPED',
      error: 'Turned off by the partner',
      nextAttemptAt: null,
    });
    // Account emails cannot be turned off
    const acc = await queueEmail(prisma, { ...base(), kind: 'payment_on_hold' });
    expect((await prisma.emailMessage.findUniqueOrThrow({ where: { id: acc as string } })).status).toBe(
      'QUEUED',
    );
    await prisma.emailMessage.update({ where: { id: acc as string }, data: { status: 'SKIPPED' } });
    await expect(queueEmail(prisma, { ...base(), kind: 'sign_in_code' })).rejects.toThrow(/sendEmailNow/);
  });

  it('retries a failing email with backoff, then marks it FAILED; staff can send it again', async () => {
    const t0 = new Date('2030-01-01T00:00:00Z');
    const id = (await queueEmail(prisma, { ...base(), kind: 'payment_failed', now: t0 })) as string;
    let at = t0;
    for (let i = 1; i <= EMAIL_MAX_ATTEMPTS; i++) {
      const due = await deliverDueEmails(prisma, { now: at, send: down, affiliateIds: [partner.id] });
      const mine = due.find((d) => d.id === id);
      expect(mine?.status, `attempt ${i}`).toBe(i < EMAIL_MAX_ATTEMPTS ? 'QUEUED' : 'FAILED');
      const m = await prisma.emailMessage.findUniqueOrThrow({ where: { id } });
      expect(m.attempts).toBe(i);
      if (m.nextAttemptAt) {
        // Not due again before its retry time
        expect(
          (await deliverDueEmails(prisma, { now: at, send: down, affiliateIds: [partner.id] })).some(
            (d) => d.id === id,
          ),
        ).toBe(false);
        at = m.nextAttemptAt;
      }
    }
    const failed = await prisma.emailMessage.findUniqueOrThrow({ where: { id } });
    expect(failed).toMatchObject({ status: 'FAILED', error: 'connection refused', nextAttemptAt: null });
    expect((at.getTime() - t0.getTime()) / 60_000).toBe(1 + 5 + 30 + 120 + 360);

    expect(await resendEmail(prisma, id)).toBe(true);
    expect((await deliverEmail(prisma, id, { send: ok }))?.status).toBe('SENT');
    expect(await resendEmail(prisma, id)).toBe(false); // only failed emails
  });

  it('sends security emails at once without keeping the code', async () => {
    const r = await sendEmailNow(
      prisma,
      { ...base(), kind: 'sign_in_code', data: { code: '918273' } },
      { send: ok },
    );
    expect(r.ok).toBe(true);
    expect(outbox.at(-1)?.text).toContain('918273');
    const m = await prisma.emailMessage.findFirstOrThrow({
      where: { userId: partner.userId, kind: 'sign_in_code' },
      orderBy: { createdAt: 'desc' },
    });
    expect(m).toMatchObject({ status: 'SENT', subject: 'Sign-in code', data: {} });
    expect(JSON.stringify(m)).not.toContain('918273');
  });
});

describe('rate limiter (SEC-6)', () => {
  it('counts per key and window, atomically, and resets in the next window', async () => {
    const bucket = `t_${run}_a`;
    const rule = { max: 3, windowSeconds: 60 };
    const now = new Date('2030-01-01T00:00:10Z');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => hitRateLimit(prisma, bucket, 'k1', rule, now)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    expect(results.find((r) => !r.allowed)?.retryAfter).toBe(50);
    expect((await hitRateLimit(prisma, bucket, 'k2', rule, now)).allowed).toBe(true);
    expect((await peekRateLimit(prisma, bucket, 'k1', rule, now)).allowed).toBe(false);
    expect((await peekRateLimit(prisma, bucket, 'k2', rule, now)).allowed).toBe(true);
    const next = new Date('2030-01-01T00:01:05Z');
    expect((await hitRateLimit(prisma, bucket, 'k1', rule, next)).allowed).toBe(true);

    // Windows older than a day are removed
    expect(await pruneRateLimits(prisma, new Date('2030-01-03T00:00:00Z'))).toBeGreaterThanOrEqual(3);
    expect(await prisma.rateLimitEntry.count({ where: { endpoint: bucket } })).toBe(0);
  });
});
