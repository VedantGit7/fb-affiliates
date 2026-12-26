import { createHash, randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Role, type UserStatus } from '@fb/db';
import { applicationAgreements, markCompliant } from '@fb/engine';
import { hashPassword } from '../../src/lib/password';
import { uniqueEmail } from './env';

export const prisma = createPrismaClient();
const created: string[] = [];

/** Create a user with a password directly in the database (test setup only). */
export async function createTestUser(opts: {
  role: Role;
  status?: UserStatus;
  prefix?: string;
  /** Staff role for ADMIN users (default super_admin); `null` makes a staff account with no role. */
  staffRole?: string | null;
  /**
   * Partners start compliant (agreements accepted, documents approved) unless this is 'none',
   * so tests that are not about compliance are not stopped by the agreement gate or payment holds.
   */
  compliance?: 'complete' | 'none';
}) {
  const email = uniqueEmail(opts.prefix ?? opts.role.toLowerCase());
  const password = `T-${randomBytes(12).toString('base64url')}`;
  const user = await prisma.user.create({
    data: {
      email,
      name: `Test ${opts.role}`,
      role: opts.role,
      status: opts.status ?? 'ACTIVE',
      staffRole:
        opts.role === 'ADMIN' ? (opts.staffRole === undefined ? 'super_admin' : opts.staffRole) : null,
    },
  });
  await prisma.account.create({
    data: {
      userId: user.id,
      accountId: user.id,
      providerId: 'credential',
      password: await hashPassword(password),
    },
  });
  let affiliate = null;
  if (opts.role === 'AFFILIATE') {
    affiliate = await prisma.affiliate.create({
      data: {
        userId: user.id,
        status: opts.status ?? 'ACTIVE',
        referralCode: `T${randomBytes(4).toString('hex').toUpperCase()}`,
        payoutDetails: {},
      },
    });
    if (opts.compliance !== 'none') await markCompliant(prisma, affiliate.id);
  }
  created.push(user.id);
  return { user, email, password, affiliate };
}

/**
 * Sets a partner's status the way staff would (ROL-4): their account in every brand and their
 * sign-in. Test setup only; the app changes one brand's account through changePartnerStatus.
 */
export async function setPartnerStatus(userId: string, status: UserStatus) {
  await prisma.affiliate.updateMany({ where: { userId }, data: { status } });
  await prisma.user.update({ where: { id: userId }, data: { status } });
}

/** What a sign-up must add (ONB-2): a country and the agreements its profile asks for, ticked. */
export async function signupFields(country = 'DE', partnerType: 'INDIVIDUAL' | 'COMPANY' = 'INDIVIDUAL') {
  const app = await applicationAgreements(prisma, DEFAULT_BRAND_ID, country, partnerType);
  return { country, acceptedVersionIds: app.agreements.map((a) => a.versionId) };
}

/** An API key for the conversion webhook (stored hashed, like the app does). */
export async function createTestApiKey(userId: string) {
  const key = `fbk_test_${randomBytes(18).toString('hex')}`;
  const row = await prisma.apiKey.create({
    data: {
      name: 'vitest',
      keyHash: createHash('sha256').update(key).digest('hex'),
      prefix: key.slice(0, 8),
      userId,
      scopes: ['write'],
    },
  });
  return { key, id: row.id };
}

export function trackUser(id: string) {
  created.push(id);
}

/** Remove everything the tests created (users cascade to their accounts, sessions and affiliates). */
export async function cleanup() {
  if (created.length) {
    const affiliates = await prisma.affiliate.findMany({
      where: { userId: { in: created } },
      select: { id: true },
    });
    const ids = affiliates.map((a) => a.id);
    // The ledger is append-only; test clean-up is the one allowed delete (see migration 0003)
    await prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
      prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: ids } } }),
    ]);
    await prisma.commission.deleteMany({ where: { affiliateId: { in: ids } } });
    // Payments keep their affiliate (Restrict); cycles that end up empty go too
    const cycles = await prisma.payment.findMany({
      where: { affiliateId: { in: ids } },
      select: { cycleId: true },
      distinct: ['cycleId'],
    });
    await prisma.invoice.deleteMany({ where: { affiliateId: { in: ids } } });
    // Payout transfers keep their part (Restrict), as the record of what a provider paid
    await prisma.payoutTransfer.deleteMany({ where: { part: { payment: { affiliateId: { in: ids } } } } });
    await prisma.paymentPart.deleteMany({ where: { payment: { affiliateId: { in: ids } } } });
    await prisma.payment.deleteMany({ where: { affiliateId: { in: ids } } });
    await prisma.paymentCycle.deleteMany({
      where: { id: { in: cycles.map((c) => c.cycleId) }, payments: { none: {} } },
    });
    await prisma.apiKey.deleteMany({ where: { userId: { in: created } } });
    // Removed first: deleting the users would both cascade these rows away and set their staff
    // columns to null in one statement, which Postgres can refuse depending on the row order
    await prisma.affiliateManagerChange.deleteMany({
      where: {
        OR: [
          { affiliateId: { in: ids } },
          { fromManagerId: { in: created } },
          { toManagerId: { in: created } },
          { changedById: { in: created } },
        ],
      },
    });
    // And fraud reviews (FRD-3): the partner's go with them, a staff decider is set to null
    await prisma.fraudReview.deleteMany({
      where: { OR: [{ affiliateId: { in: ids } }, { decidedById: { in: created } }] },
    });
    // The same for sub-affiliate history and invite links (MT-1, BEY-6)
    await prisma.affiliateMasterChange.deleteMany({
      where: { OR: [{ affiliateId: { in: ids } }, { changedById: { in: created } }] },
    });
    await prisma.partnerInvite.deleteMany({
      where: { OR: [{ masterId: { in: ids } }, { createdById: { in: created } }] },
    });
    // Compliance documents (ONB-4): the partner's go with them, a staff uploader or reviewer is set to null
    await prisma.complianceDocument.deleteMany({ where: { affiliateId: { in: ids } } });
    // System emails (COMM-1) keep their row when the user goes; test ones are removed
    await prisma.emailMessage.deleteMany({
      where: { OR: [{ userId: { in: created } }, { affiliateId: { in: ids } }] },
    });
    // Staff notes and tasks (ADM-8): a staff author and a partner removed in one statement would
    // both touch the same row, so the partner's go first
    // Splits and binary placements (MT-4, BEY-12): a staff author is set to null and a binary parent
    // is Restrict, so they go before the partners
    await prisma.affiliateSplit.deleteMany({
      where: {
        OR: [{ affiliateId: { in: ids } }, { masterId: { in: ids } }, { createdById: { in: created } }],
      },
    });
    await prisma.binaryTree.deleteMany({
      where: { OR: [{ ancestorId: { in: ids } }, { descendantId: { in: ids } }] },
    });
    await prisma.affiliate.updateMany({
      where: { OR: [{ id: { in: ids } }, { binaryParentId: { in: ids } }] },
      data: { binaryParentId: null, binarySide: null, binaryPlacedAt: null },
    });
    await prisma.partnerTask.deleteMany({ where: { affiliateId: { in: ids } } });
    await prisma.partnerNote.deleteMany({ where: { affiliateId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: created } } });
    created.length = 0;
  }
  await prisma.$disconnect();
}
