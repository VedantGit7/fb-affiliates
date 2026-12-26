import { randomBytes } from 'node:crypto';
import { createPrismaClient, type PrismaClient } from '@fb/db';

export const prisma = createPrismaClient();
export const run = randomBytes(4).toString('hex');

/** A brand of its own, so the checks see only what a test made. */
export async function testBrand(label: string) {
  const brandId = `ops-${label}-${run}`;
  await prisma.brand.create({ data: { id: brandId, name: `Ops test ${label}` } });
  const partners: { id: string; userId: string; code: string; email: string }[] = [];
  for (const n of [1, 2]) {
    const email = `ops.${label}.${run}.${n}@fb.test`;
    const user = await prisma.user.create({
      data: { email, name: `Ops ${label} ${n}`, role: 'AFFILIATE', status: 'ACTIVE' },
    });
    const code = `OP${label.slice(0, 2)}${run}${n}`.toUpperCase();
    const a = await prisma.affiliate.create({
      data: { status: user.status, userId: user.id, referralCode: code, brandId },
    });
    partners.push({ id: a.id, userId: user.id, code, email });
  }
  return { brandId, partners };
}

/** Changes rows the way somebody with database access would: around the ledger's guards. */
export async function byHand(sql: string) {
  await prisma.$transaction([
    prisma.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'"),
    prisma.$executeRawUnsafe(sql),
  ]);
}

export async function removeBrand(brandId: string) {
  await byHand(`DELETE FROM ledger_entries WHERE brand_id = '${brandId}'`);
  await byHand(`DELETE FROM ledger_postings WHERE brand_id = '${brandId}'`);
  await prisma.invoice.deleteMany({ where: { brandId } });
  await prisma.paymentPart.deleteMany({ where: { payment: { brandId } } });
  await prisma.payment.deleteMany({ where: { brandId } });
  await prisma.paymentCycle.deleteMany({ where: { brandId } });
  await prisma.commission.deleteMany({ where: { brandId } });
  await prisma.dailyStat.deleteMany({ where: { brandId } });
  await prisma.click.deleteMany({ where: { brandId } });
  await prisma.emailMessage.deleteMany({ where: { toEmail: { startsWith: 'ops.', contains: run } } });
  const users = (await prisma.affiliate.findMany({ where: { brandId }, select: { userId: true } })).map(
    (a) => a.userId,
  );
  await prisma.affiliate.deleteMany({ where: { brandId } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.connector.deleteMany({ where: { brandId } });
  await prisma.integrityCheck.deleteMany({ where: { brandId } });
  await prisma.brand.delete({ where: { id: brandId } });
}

/** The same client, answering one table's `findMany` with these rows. */
export function withRows(table: string, rows: unknown[]): PrismaClient {
  return new Proxy(prisma, {
    get(target, key) {
      if (key === table) return { findMany: async () => rows };
      const v = Reflect.get(target, key);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as PrismaClient;
}
