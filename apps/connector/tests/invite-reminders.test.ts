/**
 * The reminder to invited partners (6.67), in a brand of its own: one email shortly before the
 * link stops working, with that link, once; none for links already gone, reset links, partners
 * who chose a password, or with reminders off.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@fb/db';
import type { MailMessage } from '@fb/mail';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { remindInvitedPartners } from '../src/invite-reminders';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const brandId = `ir${run}`;
const H = 3_600_000;
const NOW = new Date();
const ago = (h: number) => new Date(NOW.getTime() - h * H);
const sent: MailMessage[] = [];
const send = async (m: MailMessage) => {
  sent.push(m);
  return { ok: true, transport: 'provider:test' as const };
};
const userIds: string[] = [];

/** A partner of the test brand with one reset link from `from` to `until` (hours from now) */
async function invited(name: string, from: number, until: number, opts: { password?: boolean } = {}) {
  const user = await prisma.user.create({
    data: { brandId, email: `${name}.${run}@ir.test`, name, status: 'ACTIVE' },
  });
  userIds.push(user.id);
  await prisma.affiliate.create({
    data: { brandId, userId: user.id, referralCode: `IR${run}${name}`.toUpperCase().slice(0, 20) },
  });
  if (opts.password)
    await prisma.account.create({
      data: { providerId: 'credential', accountId: user.id, userId: user.id, password: 'hash' },
    });
  const token = `tok${run}${name}`;
  await prisma.verification.create({
    data: {
      identifier: `reset-password:${token}`,
      value: user.id,
      createdAt: ago(-from),
      expiresAt: ago(-until),
    },
  });
  return { user, token };
}

beforeAll(async () => {
  await prisma.brand.create({
    data: { id: brandId, name: `Invite reminders ${run}`, inviteReminderHours: 24 },
  });
});

afterAll(async () => {
  await prisma.verification.deleteMany({ where: { value: { in: userIds } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.affiliate.deleteMany({ where: { brandId } });
  await prisma.account.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.brand.delete({ where: { id: brandId } });
  await prisma.$disconnect();
});

describe('invitation reminders', () => {
  it('reminds once, shortly before the link stops working, with the same link', async () => {
    const due = await invited('due', -60, 12); // a 72-hour link with 12 hours left
    await invited('early', -10, 62); // 62 hours left: not yet
    await invited('gone', -80, -8); // already stopped working
    await invited('reset', -0.5, 0.5); // a password-reset link
    await invited('chosen', -60, 12, { password: true }); // has a password now

    expect(await remindInvitedPartners(prisma, NOW, { send, brandIds: [brandId] })).toBe(1);
    expect(sent.map((m) => m.to)).toEqual([due.user.email]);
    expect(sent[0].subject).toMatch(/Reminder: choose your Funded Beyond partner password/);
    expect(sent[0].text).toContain(`/api/auth/reset-password/${due.token}?callbackURL=`);
    expect(sent[0].text).toMatch(/about 12 more hours/);
    // Logged without the link, and not again
    const log = await prisma.emailMessage.findMany({ where: { userId: due.user.id } });
    expect(log).toMatchObject([{ kind: 'partner_invite_reminder', status: 'SENT', data: {} }]);
    expect(await remindInvitedPartners(prisma, NOW, { send, brandIds: [brandId] })).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('sends none with reminders off', async () => {
    await invited('off', -60, 12);
    await prisma.brand.update({ where: { id: brandId }, data: { inviteReminderHours: 0 } });
    expect(await remindInvitedPartners(prisma, NOW, { send, brandIds: [brandId] })).toBe(0);
    await prisma.brand.update({ where: { id: brandId }, data: { inviteReminderHours: 24 } });
    expect(await remindInvitedPartners(prisma, NOW, { send, brandIds: [brandId] })).toBe(1);
  });
});
