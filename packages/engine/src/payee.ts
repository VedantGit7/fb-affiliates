/**
 * Payee lock (SPEC FIN-8). Staff set the partner's verified name when they check the ID (step
 * 3.6 adds an identity provider that sets it too). Every payout account's holder name is then
 * compared with it (@fb/shared/payee): a new account must match, and a payment to an account that
 * does not is held when approved (approvePayment).
 */
import type { PrismaClient } from '@fb/db';
import { payeeCheck } from '@fb/shared/payee';
import { decryptJson } from '@fb/shared/secret-box';

/** Where a partner's payout details are encrypted (the same as the web app's) */
export const payoutDetailsContext = (affiliateId: string) => `payout_account:${affiliateId}`;

export function accountDetails(affiliateId: string, detailsEncrypted: string): Record<string, string> {
  return decryptJson<Record<string, string>>(detailsEncrypted, payoutDetailsContext(affiliateId));
}

export interface VerifiedNameResult {
  verifiedName: string | null;
  accounts: { id: string; preview: string; payeeMatch: boolean | null }[];
}

/** Sets (or clears, with null) the partner's verified name and checks every payout account again. */
export async function setVerifiedName(
  prisma: PrismaClient,
  affiliateId: string,
  name: string | null,
  opts: { by?: string | null; source?: string; now?: Date } = {},
): Promise<VerifiedNameResult> {
  const clean = name?.replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${affiliateId} FOR NO KEY UPDATE`;
    await tx.affiliate.update({
      where: { id: affiliateId },
      data: {
        verifiedName: clean,
        verifiedNameAt: clean ? now : null,
        verifiedNameById: clean ? (opts.by ?? null) : null,
        verifiedNameSource: clean ? (opts.source ?? 'staff') : null,
      },
    });
    const accounts = await tx.affiliatePayoutAccount.findMany({
      where: { affiliateId },
      select: { id: true, preview: true, detailsEncrypted: true },
    });
    const out: VerifiedNameResult['accounts'] = [];
    for (const a of accounts) {
      const payeeMatch = payeeCheck(clean, accountDetails(affiliateId, a.detailsEncrypted));
      await tx.affiliatePayoutAccount.update({ where: { id: a.id }, data: { payeeMatch } });
      out.push({ id: a.id, preview: a.preview, payeeMatch });
    }
    return { verifiedName: clean, accounts: out };
  });
}
