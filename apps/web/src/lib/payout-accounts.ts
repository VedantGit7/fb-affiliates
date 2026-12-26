/**
 * Partner payout accounts (SPEC FIN-4b). Details are checked against the method's form
 * (@fb/shared/payout-methods), encrypted at rest (@fb/shared/secret-box) and shown only
 * as a masked preview. One account per affiliate is the default. Accounts added after the first
 * are held for the brand's payoutAccountHoldHours (default 72): a payment approved to a held
 * account goes on hold (@fb/engine approvePayment). A keyed fingerprint of where the money goes
 * lets the fraud rules find details shared between partners.
 *
 * Each account is paid in one currency the method allows (crypto methods in their coin). Accounts
 * added after the first must also be confirmed from a link emailed to the partner (P2 step 2.7):
 * until then a payment to it goes on hold, and a payment held only for that goes back to approval
 * once the partner confirms.
 *
 * Payee lock (FIN-8): once the partner's name is verified, a new account's holder name must be
 * that name. Methods without a holder name (an email or a wallet) cannot be checked.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AffiliatePayoutAccount } from '@fb/db';
import { fingerprintSecret, payoutFingerprint } from '@fb/engine';
import { defaultMethodCurrency, methodCurrencies } from '@fb/shared/currencies';
import { HOLDER_FIELD, payeeCheck } from '@fb/shared/payee';
import { maskPayoutDetails, validatePayoutDetails } from '@fb/shared/payout-methods';
import { decryptJson, encryptJson } from '@fb/shared/secret-box';
import { prisma } from '@/lib/prisma';

export const payoutAccountContext = (affiliateId: string) => `payout_account:${affiliateId}`;

/** How long a confirmation link works; the partner can ask for a new one. */
export const CONFIRM_LINK_DAYS = 7;
/** The hold reason approvePayment writes for an unconfirmed account. */
export const UNCONFIRMED_HOLD = 'payout account not confirmed';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

export class PayoutAccountError extends Error {
  constructor(
    message: string,
    public readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

export async function createPayoutAccount(input: {
  affiliateId: string;
  methodKey: string;
  details: unknown;
  label?: string;
  makeDefault?: boolean;
  currency?: string;
  now?: Date;
}): Promise<{ account: AffiliatePayoutAccount; confirmToken: string | null }> {
  const checked = validatePayoutDetails(input.methodKey, input.details);
  if (!checked.ok) throw new PayoutAccountError('Payout details are not valid', checked.errors);

  const affiliate = await prisma.affiliate.findUnique({
    where: { id: input.affiliateId },
    select: {
      brandId: true,
      country: true,
      verifiedName: true,
      brand: { select: { payoutAccountHoldHours: true } },
    },
  });
  if (!affiliate) throw new PayoutAccountError('Affiliate not found');
  const method = await prisma.payoutMethodSetting.findUnique({
    where: { brandId_methodKey: { brandId: affiliate.brandId, methodKey: input.methodKey } },
  });
  if (!method || !methodAvailable(method, affiliate.country))
    throw new PayoutAccountError('This payout method is not available');
  const allowed = methodCurrencies(method.methodKey, method.currencies);
  const currency =
    input.currency?.trim().toUpperCase() || defaultMethodCurrency(method.methodKey, method.currencies);
  if (!allowed.includes(currency))
    throw new PayoutAccountError('This method cannot pay in that currency', {
      currency: 'Choose a currency from the list',
    });
  // Payee lock (FIN-8): once the partner's name is verified, the holder must be that name
  const payeeMatch = payeeCheck(affiliate.verifiedName, checked.details);
  if (payeeMatch === false)
    throw new PayoutAccountError('The account holder must be the name on your verified ID', {
      [HOLDER_FIELD]: `Use the name on your verified ID: ${affiliate.verifiedName}`,
    });
  const now = input.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${input.affiliateId} FOR NO KEY UPDATE`;
    const existing = await tx.affiliatePayoutAccount.count({ where: { affiliateId: input.affiliateId } });
    const isDefault = input.makeDefault === true || existing === 0;
    // A partner's very first account is trusted; any later one (also after removing the old
    // ones, or once payments exist) is held for a while (BEY-5), so a stolen login cannot
    // redirect the next payment straight away
    const paid = await tx.payment.count({ where: { affiliateId: input.affiliateId } });
    const hours = affiliate.brand.payoutAccountHoldHours;
    const later = existing > 0 || paid > 0;
    const holdUntil = later && hours > 0 ? new Date(now.getTime() + hours * 3_600_000) : null;
    // A later account is confirmed from the email (the first one is trusted, like the hold)
    const confirmToken = later ? newToken() : null;
    if (isDefault) {
      await tx.affiliatePayoutAccount.updateMany({
        where: { affiliateId: input.affiliateId, isDefault: true },
        data: { isDefault: false },
      });
    }
    const account = await tx.affiliatePayoutAccount.create({
      data: {
        currency,
        verifiedAt: confirmToken ? null : now,
        verifyTokenHash: confirmToken ? hashToken(confirmToken) : null,
        verifySentAt: confirmToken ? now : null,
        affiliateId: input.affiliateId,
        methodId: method.id,
        label: input.label?.trim() || null,
        detailsEncrypted: encryptJson(checked.details, payoutAccountContext(input.affiliateId)),
        // Finds the same wallet or account on another partner (FRD-2)
        detailsFingerprint: payoutFingerprint(checked.details, fingerprintSecret()),
        preview: maskPayoutDetails(
          method.methodKey as Parameters<typeof maskPayoutDetails>[0],
          checked.details,
        ),
        isDefault,
        holdUntil,
        payeeMatch,
      },
    });
    return { account, confirmToken };
  });
}

/** A new confirmation link for an account not confirmed yet (the old link stops working). */
export async function renewConfirmToken(accountId: string, now = new Date()): Promise<string> {
  const token = newToken();
  await prisma.affiliatePayoutAccount.update({
    where: { id: accountId },
    data: { verifyTokenHash: hashToken(token), verifySentAt: now },
  });
  return token;
}

/**
 * Confirms the partner's account from the emailed link. Payments held only because it was not
 * confirmed go back to approval. Returns the account, or null when the link is wrong or expired.
 */
export async function confirmPayoutAccount(affiliateId: string, token: string, now = new Date()) {
  const account = await prisma.affiliatePayoutAccount.findFirst({
    where: { affiliateId, verifyTokenHash: hashToken(token), verifiedAt: null },
  });
  if (!account?.verifySentAt) return null;
  if (now.getTime() - account.verifySentAt.getTime() > CONFIRM_LINK_DAYS * 86_400_000) return null;
  const released = await prisma.$transaction(async (tx) => {
    await tx.affiliatePayoutAccount.update({
      where: { id: account.id },
      data: { verifiedAt: now, verifyTokenHash: null },
    });
    const left = await tx.affiliatePayoutAccount.count({ where: { affiliateId, verifiedAt: null } });
    if (left) return 0;
    const r = await tx.payment.updateMany({
      where: { affiliateId, status: 'ON_HOLD', holdReason: { startsWith: UNCONFIRMED_HOLD } },
      data: { status: 'IN_APPROVAL', holdReason: null },
    });
    return r.count;
  });
  return { account, released };
}

/** The link in the email: the partner's payouts page, which confirms it once they are signed in. */
export const confirmUrl = (appUrl: string, token: string) =>
  `${appUrl}/affiliate/payouts?confirm=${encodeURIComponent(token)}`;

/** On, and open to the affiliate's country (an empty list = everywhere), FIN-4. */
export function methodAvailable(
  method: { enabled: boolean; countries: string[] },
  country: string | null | undefined,
): boolean {
  if (!method.enabled) return false;
  return method.countries.length === 0 || (!!country && method.countries.includes(country.toUpperCase()));
}

/** The full details, for paying out. Never send these to the browser. */
export function readPayoutDetails(account: Pick<AffiliatePayoutAccount, 'affiliateId' | 'detailsEncrypted'>) {
  return decryptJson<Record<string, string>>(
    account.detailsEncrypted,
    payoutAccountContext(account.affiliateId),
  );
}
