/**
 * Self-billing invoices (FIN-7, P2 step 2.7). Funded Beyond issues the invoice in the partner's
 * name for what it paid them: one invoice per payment, for its parts that were paid, once no part
 * is left to send. If a paid part bounces later, the invoice is cancelled and, when other parts
 * stay paid, a new one is issued for those. Numbers run per brand and year without gaps
 * ("SB-2026-000001"): the counter is taken in the same transaction as the payment change.
 *
 * The partner's billing details and the company's legal details (Payouts → Settings) are copied
 * onto the invoice when it is issued, so later edits do not change issued invoices. The PDF is
 * drawn from the stored invoice (apps/web lib/invoice-pdf).
 */
import type { Prisma } from '@fb/db';
import { countryName } from '@fb/shared/countries';
import { PAYOUT_METHODS } from '@fb/shared/payout-methods';

type Tx = Prisma.TransactionClient;

export interface InvoiceCompany {
  legalName: string;
  address: string;
  registrationNumber: string;
  taxId: string;
  email: string;
  /** Printed under the totals, e.g. the self-billing agreement or VAT wording */
  note: string;
}

export const INVOICE_COMPANY_FIELDS: readonly (keyof InvoiceCompany)[] = [
  'legalName',
  'address',
  'registrationNumber',
  'taxId',
  'email',
  'note',
];

/** The company details from the brand's invoice settings (read leniently). */
export function readInvoiceCompany(value: unknown, fallbackName: string): InvoiceCompany {
  const o = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '');
  return {
    legalName: str('legalName') || fallbackName,
    address: str('address'),
    registrationNumber: str('registrationNumber'),
    taxId: str('taxId'),
    email: str('email'),
    note: str('note'),
  };
}

/** The legal details an invoice needs before it can be relied on (shown as a warning to staff). */
export function missingCompanyDetails(c: InvoiceCompany): string[] {
  const missing: string[] = [];
  if (!c.address) missing.push('address');
  if (!c.registrationNumber) missing.push('registration number');
  return missing;
}

export interface InvoiceSupplier {
  name: string;
  contactName: string;
  email: string;
  address: string;
  country: string;
  taxId: string;
  partnerType: string;
  referralCode: string;
}

export interface InvoiceLine {
  label: string;
  amountCents: number;
}

export interface InvoicePaidPart {
  method: string;
  preview: string;
  currency: string;
  amountBaseCents: number;
  /** Fee taken off what the partner received (0 when the company paid it) */
  feeCents: number;
  amountMinor: number;
  rate: string;
  reference: string | null;
  paidAt: string | null;
}

const KIND_LABEL: Record<string, string> = {
  CPA: 'CPA commissions',
  REVSHARE: 'RevShare commissions',
  MILESTONE: 'Milestone bonuses',
  BONUS: 'Bonuses',
  BOUNTY: 'Bounties',
  BOOST: 'Boosts',
  TIER_ADJUSTMENT: 'Tier adjustments',
  PAYOUT_DEDUCTION: 'RevShare taken back for trader payouts',
  CPL: 'CPL commissions (per sign-up)',
  CPC: 'CPC commissions (per click)',
  FORMULA: 'Formula plan commissions',
  HWM_ADJUSTMENT: 'High-water mark adjustments',
  IB: 'IB commissions on trading',
  SPLIT: 'Split commission with a master',
  BINARY: 'Binary bonus',
  LOYALTY: 'Loyalty level: extra commission',
  LOYALTY_BONUS: 'Loyalty level bonuses',
  PRIZE: 'Competition prizes',
  NETWORK: 'Offer goals (network)',
};

const methodLabel = (key: string) =>
  (PAYOUT_METHODS as Record<string, { label: string } | undefined>)[key]?.label ?? key;

/** The next number for the brand and year, in the caller's transaction (no gaps on rollback). */
async function nextNumber(tx: Tx, brandId: string, at: Date): Promise<string> {
  const year = at.getUTCFullYear();
  const rows = await tx.$queryRaw<{ last: number }[]>`
    INSERT INTO invoice_sequences (brand_id, year, last) VALUES (${brandId}, ${year}, 1)
    ON CONFLICT (brand_id, year) DO UPDATE SET last = invoice_sequences.last + 1
    RETURNING last`;
  return `SB-${year}-${String(rows[0].last).padStart(6, '0')}`;
}

/** What the payment is made of: its commissions by kind, adjustments, and earlier balance. */
async function invoiceLines(tx: Tx, paymentId: string, amountBaseCents: number): Promise<InvoiceLine[]> {
  const entries = await tx.ledgerEntry.findMany({
    where: { paymentId, type: { in: ['COMMISSION', 'SUB_AFFILIATE_COMMISSION', 'ADJUSTMENT', 'CLAWBACK'] } },
    select: {
      type: true,
      amountBaseCents: true,
      note: true,
      commission: { select: { kind: true, tierLevel: true } },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const byLabel = new Map<string, number>();
  const add = (label: string, cents: number) => byLabel.set(label, (byLabel.get(label) ?? 0) + cents);
  for (const e of entries) {
    if (e.commission) {
      const label =
        e.commission.tierLevel > 0
          ? 'Sub-affiliate overrides'
          : (KIND_LABEL[e.commission.kind ?? ''] ?? 'Commissions');
      add(label, e.amountBaseCents);
    } else add(e.note ? `Adjustment: ${e.note}`.slice(0, 120) : 'Adjustments', e.amountBaseCents);
  }
  const lines = [...byLabel].map(([label, amountCents]) => ({ label, amountCents }));
  const listed = lines.reduce((t, l) => t + l.amountCents, 0);
  if (listed !== amountBaseCents)
    lines.push({ label: 'Balance from earlier periods', amountCents: amountBaseCents - listed });
  return lines;
}

/**
 * Brings the payment's invoice in step with its parts: issues one when no part is left to send and
 * some were paid; cancels the current one when what was paid changed (a paid part bounced).
 */
export async function syncInvoice(tx: Tx, paymentId: string, now: Date): Promise<void> {
  const p = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: {
      parts: { orderBy: { position: 'asc' } },
      cycle: { select: { label: true } },
      brand: { select: { name: true, baseCurrency: true, invoiceSettings: true } },
      affiliate: {
        select: {
          referralCode: true,
          companyName: true,
          address: true,
          taxId: true,
          country: true,
          partnerType: true,
          user: { select: { name: true, email: true } },
        },
      },
      invoices: { where: { status: 'ISSUED' } },
    },
  });
  if (!p.parts.length || p.parts.some((x) => x.status === 'TO_SEND')) return;
  const paid = p.parts.filter((x) => x.status === 'PAID');
  const paidCents = paid.reduce((t, x) => t + x.amountBaseCents, 0);
  const current = p.invoices[0] ?? null;
  if (current && current.amountBaseCents === paidCents) return;
  if (current)
    await tx.invoice.update({
      where: { id: current.id },
      data: { status: 'CANCELLED', cancelledAt: now, cancelReason: 'A paid part of the payment bounced' },
    });
  if (!paidCents) return;

  const a = p.affiliate;
  const supplier: InvoiceSupplier = {
    name: (a.partnerType === 'COMPANY' && a.companyName) || a.companyName || a.user.name,
    contactName: a.user.name,
    email: a.user.email,
    address: a.address ?? '',
    country: a.country ? `${countryName(a.country)} (${a.country})` : '',
    taxId: a.taxId ?? '',
    partnerType: a.partnerType,
    referralCode: a.referralCode,
  };
  const company = readInvoiceCompany(p.brand.invoiceSettings, p.brand.name);
  const lines =
    paidCents === p.amountBaseCents
      ? await invoiceLines(tx, p.id, paidCents)
      : [
          {
            label: `Part of the payment for ${p.cycle.label} (the rest could not be sent)`,
            amountCents: paidCents,
          },
        ];
  const paidParts: InvoicePaidPart[] = paid.map((x) => ({
    method: methodLabel(x.methodKey),
    preview: x.accountPreview,
    currency: x.payoutCurrency,
    amountBaseCents: x.amountBaseCents,
    feeCents: x.feePaidBy === 'affiliate' ? x.feeCents : 0,
    amountMinor: x.amountPayoutCents,
    rate: x.fxRate.toString(),
    reference: x.reference,
    paidAt: x.paidAt?.toISOString() ?? null,
  }));
  const issuedAt = paid.reduce<Date>((d, x) => (x.paidAt && x.paidAt > d ? x.paidAt : d), new Date(0));
  await tx.invoice.create({
    data: {
      brandId: p.brandId,
      number: await nextNumber(tx, p.brandId, now),
      paymentId: p.id,
      affiliateId: p.affiliateId,
      currency: p.brand.baseCurrency,
      amountBaseCents: paidCents,
      feeCents: paidParts.reduce((t, x) => t + x.feeCents, 0),
      lines: lines as unknown as Prisma.InputJsonValue,
      paidParts: paidParts as unknown as Prisma.InputJsonValue,
      supplier: supplier as unknown as Prisma.InputJsonValue,
      customer: company as unknown as Prisma.InputJsonValue,
      period: p.cycle.label,
      issuedAt: issuedAt.getTime() ? issuedAt : now,
      createdAt: now,
    },
  });
}
