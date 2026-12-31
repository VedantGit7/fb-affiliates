/**
 * Personal data requests (SPEC SEC-7, GDPR articles 15 and 17).
 *
 * Export: everything held about a partner, as JSON: account, profile, payout methods (the masked
 * summary only: full details are encrypted and are the partner's own input), sign-ins, emails,
 * commissions, payments and their own actions. Traders they referred are other people: only the
 * count is included.
 *
 * Erase: the partner's personal data is removed or replaced, and the account can no longer be
 * used. Financial records (commissions, payments, ledger) and the audit log are kept, as the law
 * requires, but point to an anonymous account. A partner with money owed or a payment in progress
 * cannot be erased until that is settled.
 *
 * Traders: the platform holds the trader's account; here a trader has only a hashed email, a
 * country and the raw event payloads (which may hold their name or email). Erasing removes those.
 */
import type { Prisma } from '@fb/db';
import { setMemberStatus } from '@fb/ingest';
import { logger } from '@fb/telemetry/log';
import { forgetCrmContact } from './apps';
import { ledgerBalanceCents } from './ledger';
import { prisma } from './prisma';
import { emailHash } from './sign-in-record';

const log = logger('privacy');

const ERASED_NAME = 'Erased partner';
export const erasedEmail = (userId: string) => `erased-${userId}@erased.invalid`;

export async function exportPartnerData(affiliateId: string) {
  const a = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: {
      id: true,
      referralCode: true,
      country: true,
      companyName: true,
      phone: true,
      telegram: true,
      website: true,
      address: true,
      taxId: true,
      notificationPrefs: true,
      createdAt: true,
      userId: true,
      user: {
        select: {
          email: true,
          name: true,
          status: true,
          createdAt: true,
          lastLogin: true,
          emailVerified: true,
          telegramLink: { select: { username: true, createdAt: true } },
        },
      },
      _count: { select: { traders: true, clicks: true } },
    },
  });
  if (!a) return null;
  // Their sign-in record (6.71): what each step did, the site and device; never a password
  const signInRecord = await prisma.signInEvent.findMany({
    where: { userId: a.userId },
    orderBy: { createdAt: 'desc' },
    select: {
      createdAt: true,
      step: true,
      outcome: true,
      site: true,
      device: true,
      ipPrefix: true,
      ref: true,
    },
  });
  const [payoutAccounts, sessions, emails, commissions, payments, actions, aiQuestions, content, tours] =
    await Promise.all([
      prisma.affiliatePayoutAccount.findMany({
        where: { affiliateId },
        select: {
          label: true,
          preview: true,
          isDefault: true,
          createdAt: true,
          method: { select: { methodKey: true } },
        },
      }),
      prisma.session.findMany({
        where: { userId: a.userId },
        select: { createdAt: true, expiresAt: true, ipAddress: true, userAgent: true },
      }),
      prisma.emailMessage.findMany({
        where: { OR: [{ affiliateId }, { userId: a.userId }] },
        orderBy: { createdAt: 'asc' },
        select: { kind: true, subject: true, toEmail: true, status: true, createdAt: true, sentAt: true },
      }),
      prisma.commission.findMany({
        where: { affiliateId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, amountCents: true, status: true, createdAt: true },
      }),
      prisma.payment.findMany({
        where: { affiliateId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          status: true,
          amountBaseCents: true,
          payoutCurrency: true,
          amountPayoutCents: true,
          accountPreview: true,
          reference: true,
          paidAt: true,
          createdAt: true,
        },
      }),
      prisma.auditLog.findMany({
        where: { actorId: a.userId },
        orderBy: { createdAt: 'asc' },
        select: { action: true, objectType: true, createdAt: true, ipPrefix: true },
      }),
      // Questions asked to the AI about their reports (AI-2)
      prisma.aiRun.findMany({
        where: { affiliateId },
        orderBy: { createdAt: 'asc' },
        select: { question: true, answer: true, status: true, createdAt: true },
      }),
      // What they made with the content kit (BEY-18)
      prisma.contentItem.findMany({
        where: { affiliateId },
        orderBy: { createdAt: 'asc' },
        select: {
          kind: true,
          language: true,
          body: true,
          headline: true,
          cta: true,
          status: true,
          createdAt: true,
        },
      }),
      // Guided tours they finished or skipped (APP-1)
      prisma.appTourView.findMany({
        where: { userId: a.userId },
        select: { tourKey: true, version: true, status: true, updatedAt: true },
      }),
    ]);
  const { _count, userId: _u, user, ...profile } = a;
  return {
    exportedAt: new Date().toISOString(),
    account: user,
    profile,
    payoutMethods: payoutAccounts.map(({ method, ...p }) => ({ ...p, method: method.methodKey })),
    signIns: sessions,
    signInRecord,
    emails,
    commissions,
    payments,
    yourActions: actions,
    aiQuestions,
    contentKit: content,
    guidedTours: tours,
    referredTraders: _count.traders,
    clicks: _count.clicks,
    note: 'Amounts are in cents. Payout method details are shown masked; the full details are the ones you entered.',
  };
}

export type EraseResult = { ok: true } | { ok: false; error: string };

export async function erasePartner(affiliateId: string): Promise<EraseResult> {
  const a = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: { userId: true, status: true, user: { select: { email: true, role: true } } },
  });
  if (!a) return { ok: false, error: 'Partner not found' };
  if (a.user.role !== 'AFFILIATE') return { ok: false, error: 'Only partner accounts can be erased here' };
  if (a.status === 'ACTIVE' || a.status === 'SUSPENDED')
    return { ok: false, error: 'Close the partner account first (status Terminated)' };
  const open = await prisma.payment.count({
    where: { affiliateId, status: { in: ['IN_APPROVAL', 'ON_HOLD', 'APPROVED'] } },
  });
  if (open) return { ok: false, error: 'A payment to this partner is still in progress' };
  // Erasing removes the person's sign-in, which their accounts in other brands share (ROL-4)
  const others = await prisma.$queryRaw<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM affiliates
    WHERE user_id = ${a.userId} AND id <> ${affiliateId} AND status <> 'TERMINATED'`;
  if (others[0]?.n)
    return {
      ok: false,
      error: 'This person is also a partner of another brand; that account must be closed first',
    };
  if ((await ledgerBalanceCents(affiliateId)) > 0)
    return { ok: false, error: 'The partner still has money owed; pay or settle the balance first' };

  const email = erasedEmail(a.userId);
  // Their contact in the CRM (APP-1) is deleted there too; a failure is noted, not a reason to stop
  const crm = await forgetCrmContact(prisma, affiliateId);
  if (crm) log.warn('the CRM contact could not be deleted', { affiliateId, error: crm });
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: a.userId },
      data: {
        email,
        name: ERASED_NAME,
        status: 'TERMINATED',
        emailVerified: false,
        twoFactorEnabled: false,
        profilePicture: null,
        telegram: null,
        whatsapp: null,
      },
    });
    // Sign-in methods, sessions, two-step secrets and pending codes
    await tx.session.deleteMany({ where: { userId: a.userId } });
    await tx.account.deleteMany({ where: { userId: a.userId } });
    await tx.twoFactor.deleteMany({ where: { userId: a.userId } });
    await tx.telegramLink.deleteMany({ where: { userId: a.userId } });
    await tx.telegramLinkCode.deleteMany({ where: { userId: a.userId } });
    await tx.verification.deleteMany({ where: { identifier: { contains: a.user.email } } });
    // Password links, and the sign-in record with tries made with their address (6.71)
    await tx.verification.deleteMany({
      where: { value: a.userId, identifier: { startsWith: 'reset-password:' } },
    });
    await tx.signInEvent.deleteMany({
      where: { OR: [{ userId: a.userId }, { emailHash: emailHash(a.user.email) }] },
    });
    await tx.affiliate.update({
      where: { id: affiliateId },
      data: {
        companyName: null,
        phone: null,
        telegram: null,
        website: null,
        address: null,
        taxId: null,
        status: 'TERMINATED',
        statusReason: null,
        payoutDetails: {} as Prisma.InputJsonValue,
        tags: [],
      },
    });
    await tx.affiliatePayoutAccount.updateMany({
      where: { affiliateId },
      data: {
        detailsEncrypted: '',
        detailsFingerprint: null,
        label: null,
        preview: 'Erased',
        isDefault: false,
      },
    });
    await tx.emailMessage.updateMany({
      where: { OR: [{ affiliateId }, { userId: a.userId }] },
      data: { toEmail: email, data: {} as Prisma.InputJsonValue },
    });
    // Their questions to the AI and its answers; the cost stays for the monthly total (AI-2)
    await tx.aiRun.updateMany({
      where: { affiliateId },
      data: { question: null, answer: null, aiText: null },
    });
    // What they made with the content kit: gone, and so are their embedded banners
    await tx.contentItem.deleteMany({ where: { affiliateId } });
    // Which guided tours they saw (APP-1)
    await tx.appTourView.deleteMany({ where: { userId: a.userId } });
  });
  return { ok: true };
}

export async function exportTraderData(traderId: string) {
  return prisma.trader.findUnique({
    where: { id: traderId },
    select: {
      id: true,
      platform: true,
      externalId: true,
      country: true,
      signedUpAt: true,
      firstPurchaseAt: true,
      attributionMethod: true,
      promoCode: true,
      affiliate: { select: { referralCode: true } },
      // Refer a friend (RAF-1): their code, who invited them is another person and only counted
      friendMember: {
        select: {
          code: true,
          status: true,
          createdAt: true,
          _count: { select: { referrals: { where: { status: 'JOINED' } } } },
        },
      },
      friendReferral: { select: { joinedAt: true, via: true, status: true } },
      friendRewards: {
        orderBy: { purchasedAt: 'asc' },
        select: {
          side: true,
          kind: true,
          percent: true,
          amountCents: true,
          currency: true,
          status: true,
          purchasedAt: true,
          givenAt: true,
          code: { select: { code: true, expiresAt: true, uses: true } },
        },
      },
      tradingAccounts: { select: { platform: true, externalId: true, createdAt: true } },
      events: {
        orderBy: { occurredAt: 'asc' },
        select: {
          type: true,
          externalId: true,
          amountCents: true,
          currency: true,
          occurredAt: true,
          payload: true,
        },
      },
    },
  });
}

/** Removes a trader's personal data; their purchases and the commissions on them stay. */
export async function eraseTrader(traderId: string): Promise<EraseResult> {
  const t = await prisma.trader.findUnique({
    where: { id: traderId },
    select: { id: true, brandId: true, friendMember: { select: { id: true, status: true } } },
  });
  if (!t) return { ok: false, error: 'Trader not found' };
  // Their link to invite friends stops; rewards that were not given yet are not given any more
  if (t.friendMember?.status === 'ACTIVE')
    await setMemberStatus(prisma, {
      brandId: t.brandId,
      memberId: t.friendMember.id,
      block: true,
      reason: 'Personal data erased',
    });
  await prisma.$transaction([
    prisma.trader.update({ where: { id: traderId }, data: { emailHash: null, country: null } }),
    prisma.platformEvent.updateMany({
      where: { traderId },
      data: { payload: { erased: true } as Prisma.InputJsonValue },
    }),
  ]);
  return { ok: true };
}
