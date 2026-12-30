/**
 * The staff daily summary (6.69), in a brand of its own (Dubai time): sent at the hour each person
 * chose, once a day, only what their role and data scope cover, and not at all when nothing waits.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localDay, sendStaffDigests } from '../src/staff-digest';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const brandId = `sd${run}`;
// 09:30 in Dubai (UTC+4)
const NOW = new Date('2026-12-31T05:30:00Z');
const userIds: string[] = [];

async function person(name: string, data: Record<string, unknown>) {
  const u = await prisma.user.create({
    data: { brandId, email: `${name}.${run}@sd.test`, name, status: 'ACTIVE', ...data },
  });
  userIds.push(u.id);
  return u;
}
const staff = (name: string, data: Record<string, unknown>) =>
  person(name, { role: 'ADMIN', staffRole: 'super_admin', staffBrandIds: [brandId], ...data });

async function applicant(name: string, managerId?: string) {
  const u = await person(name, { role: 'AFFILIATE' });
  await prisma.affiliate.create({
    data: {
      brandId,
      userId: u.id,
      status: 'PENDING',
      referralCode: `SD${run}${name}`.toUpperCase().slice(0, 20),
      ...(managerId && { managerId }),
    },
  });
}

let owner: { id: string };
let analyst: { id: string };
let evening: { id: string };
let assigned: { id: string };

beforeAll(async () => {
  await prisma.brand.create({ data: { id: brandId, name: `Digest ${run}`, timeZone: 'Asia/Dubai' } });
  owner = await staff('owner', { digestHour: 8 });
  analyst = await staff('analyst', { staffRole: 'analyst', digestHour: 8 });
  evening = await staff('evening', { digestHour: 20 });
  assigned = await staff('assigned', { digestHour: 9, dataScope: 'ASSIGNED' });
  await applicant('one', assigned.id);
  await applicant('two');
});

afterAll(async () => {
  await prisma.emailMessage.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.affiliate.deleteMany({ where: { brandId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.brand.delete({ where: { id: brandId } });
  await prisma.$disconnect();
});

const digestOf = (userId: string) =>
  prisma.emailMessage.findMany({ where: { userId, kind: 'staff_digest' }, orderBy: { createdAt: 'asc' } });

describe('the staff daily summary', () => {
  it('reads the day and hour in the brand’s time zone', () => {
    expect(localDay(NOW, 'Asia/Dubai')).toEqual({ date: '2026-12-31', hour: 9, minute: 30 });
    expect(localDay(NOW, 'America/New_York')).toMatchObject({ date: '2026-12-31', hour: 0 });
    expect(localDay(NOW, 'Not/AZone')).toMatchObject({ hour: 5 });
  });

  it('goes at the chosen hour, with what the role and data scope cover, once a day', async () => {
    expect(await sendStaffDigests(prisma, NOW, { userIds })).toBe(2);
    const [mail] = await digestOf(owner.id);
    expect(mail).toMatchObject({ status: 'QUEUED', subject: '2 things wait for you in the back office' });
    expect(mail?.data).toMatchObject({
      date: '2026-12-31',
      sections: [
        { brand: null, items: [{ key: 'applications', label: 'Applications to decide', count: 2 }] },
      ],
    });
    // Only the partner they manage
    expect((await digestOf(assigned.id))[0]?.data).toMatchObject({
      sections: [{ items: [{ key: 'applications', count: 1 }] }],
    });
    // Nothing for the analyst's role: no email, but the day is done; the evening one waits
    expect(await digestOf(analyst.id)).toEqual([]);
    const [a, e] = await Promise.all(
      [analyst, evening].map((s) => prisma.user.findUniqueOrThrow({ where: { id: s.id } })),
    );
    expect(a.digestSentAt).toEqual(NOW);
    expect(e.digestSentAt).toBeNull();

    // Not twice the same day; the evening one at 20:30; again the next day
    const later = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
    expect(await sendStaffDigests(prisma, later(1), { userIds })).toBe(0);
    expect(await sendStaffDigests(prisma, later(11), { userIds })).toBe(1);
    expect(await sendStaffDigests(prisma, later(24), { userIds })).toBe(2);
    expect(await digestOf(owner.id)).toHaveLength(2);
    expect(await digestOf(evening.id)).toHaveLength(1);
  });

  it('is not sent to someone who turned it off', async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { digestHour: null, digestSentAt: null } });
    expect(
      await sendStaffDigests(prisma, new Date(NOW.getTime() + 48 * 3_600_000), { userIds: [owner.id] }),
    ).toBe(0);
  });
});
