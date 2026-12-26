/**
 * Affiliate ledger (SPEC FIN-1). Entries are append-only (a database trigger refuses
 * UPDATE and DELETE); the balance is always the sum of the entries, never a stored number.
 */
import { prisma } from '@/lib/prisma';

/** Current balance in base-currency cents. */
export async function ledgerBalanceCents(affiliateId: string): Promise<number> {
  const { _sum } = await prisma.ledgerEntry.aggregate({
    where: { affiliateId },
    _sum: { amountBaseCents: true },
  });
  return _sum.amountBaseCents ?? 0;
}
