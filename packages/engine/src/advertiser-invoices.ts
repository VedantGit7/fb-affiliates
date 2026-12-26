/**
 * Advertiser invoices (NET-6, P4 step 4.11): what an advertiser is billed for the results its
 * offers received in a period, and what it has paid.
 *
 * - A result is billed once, at what the advertiser pays for it less what refunds took back
 *   (results over a cap or refused cost nothing). Each result remembers the invoice that billed it
 *   and how much has been billed for it so far.
 * - A refund after a result was billed is taken back on the advertiser's next invoice, as a line
 *   of its own, so issued invoices never change.
 * - Numbers run per brand and year without gaps ("ADV-2026-0001"), taken under a lock in the
 *   same transaction that issues the invoice. The prefix, first number, payment terms and texts
 *   are the brand's own (network settings).
 * - The issuer (the brand's company details) and the customer (the advertiser's billing details)
 *   are copied onto the invoice when it is issued.
 * - Money received is recorded against an invoice; an invoice is PAID once nothing is open. Only
 *   the advertiser's latest invoice can be cancelled, and only while nothing was paid on it.
 */
import type { Prisma } from '@fb/db';
import { advertiserInvoiceNumber, nextInvoiceSeq, readAdvertiserInvoiceSettings } from '@fb/shared/offers';
import { readInvoiceCompany } from './invoices';

type Tx = Prisma.TransactionClient;

export interface AdvertiserInvoiceLine {
  label: string;
  count: number;
  amountCents: number;
}

export interface AdvertiserInvoiceCustomer {
  name: string;
  address: string;
  email: string;
  taxId: string;
}

export interface AdvertiserInvoicePreview {
  lines: AdvertiserInvoiceLine[];
  totalCents: number;
  /** Results billed for the first time, and what each is billed */
  billed: { id: string; cents: number }[];
  /** Results billed before whose amount refunds have changed since */
  adjustments: { conversionId: string; from: number; to: number }[];
}

/** What a result may be billed in all: the advertiser's amount less refunds, nothing when not charged */
export const billableCents = (c: {
  status: string;
  advertiserCents: number;
  advertiserReversedCents: number;
}) =>
  c.status === 'APPROVED' || c.status === 'REVERSED'
    ? Math.max(0, c.advertiserCents - c.advertiserReversedCents)
    : 0;

/** The invoice an advertiser would get for a period now (nothing is written). */
export async function previewAdvertiserInvoice(
  tx: Tx,
  advertiserId: string,
  from: Date,
  toExclusive: Date,
): Promise<AdvertiserInvoicePreview> {
  const [fresh, earlier] = await Promise.all([
    tx.networkConversion.findMany({
      where: { advertiserId, invoiceId: null, occurredAt: { gte: from, lt: toExclusive } },
      include: { offer: { select: { name: true } }, goal: { select: { name: true } } },
      orderBy: { occurredAt: 'asc' },
    }),
    tx.networkConversion.findMany({
      where: { advertiserId, invoiceId: { not: null } },
      select: {
        id: true,
        status: true,
        advertiserCents: true,
        advertiserReversedCents: true,
        invoicedCents: true,
      },
    }),
  ]);
  const groups = new Map<string, AdvertiserInvoiceLine>();
  const billed: { id: string; cents: number }[] = [];
  for (const c of fresh) {
    const cents = billableCents(c);
    if (cents <= 0) continue;
    billed.push({ id: c.id, cents });
    const label = `${c.offer.name}: ${c.goal.name}`;
    const g = groups.get(label) ?? { label, count: 0, amountCents: 0 };
    g.count += 1;
    g.amountCents += cents;
    groups.set(label, g);
  }
  const lines = [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
  const adjustments = earlier
    .map((c) => ({ conversionId: c.id, from: c.invoicedCents, to: billableCents(c) }))
    .filter((a) => a.to !== a.from);
  if (adjustments.length)
    lines.push({
      label: 'Refunds on results billed before',
      count: adjustments.length,
      amountCents: adjustments.reduce((s, a) => s + (a.to - a.from), 0),
    });
  return { lines, totalCents: lines.reduce((s, l) => s + l.amountCents, 0), billed, adjustments };
}

export class AdvertiserInvoiceError extends Error {}

/** Issues the invoice for a period: numbers it, copies the details and marks the results billed. */
export async function issueAdvertiserInvoice(
  tx: Tx,
  input: { advertiserId: string; from: Date; toExclusive: Date; now: Date; createdById: string | null },
) {
  const advertiser = await tx.advertiser.findUniqueOrThrow({
    where: { id: input.advertiserId },
    include: { brand: { select: { id: true, name: true, baseCurrency: true, invoiceSettings: true } } },
  });
  const brandId = advertiser.brandId;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`advertiser_invoice:${brandId}`}))::text`;
  const preview = await previewAdvertiserInvoice(tx, advertiser.id, input.from, input.toExclusive);
  if (preview.totalCents <= 0)
    throw new AdvertiserInvoiceError(
      preview.lines.length
        ? 'Refunds are more than the new results: nothing to bill yet, they are taken back on a later invoice'
        : 'There is nothing to bill for this period',
    );
  const network = await tx.networkSettings.findUnique({
    where: { brandId },
    select: { invoiceSettings: true },
  });
  const settings = readAdvertiserInvoiceSettings(network?.invoiceSettings);
  const year = input.now.getUTCFullYear();
  const taken = await tx.advertiserInvoice.findMany({
    where: { brandId, number: { startsWith: `${settings.prefix}-${year}-` } },
    select: { number: true },
  });
  const number = advertiserInvoiceNumber(
    settings.prefix,
    year,
    nextInvoiceSeq(
      settings.prefix,
      year,
      taken.map((t) => t.number),
      settings.startAt,
    ),
  );
  const company = readInvoiceCompany(advertiser.brand.invoiceSettings, advertiser.brand.name);
  const customer: AdvertiserInvoiceCustomer = {
    name: advertiser.companyName?.trim() || advertiser.name,
    address: advertiser.billingAddress?.trim() ?? '',
    email: advertiser.billingEmail?.trim() ?? '',
    taxId: advertiser.taxId?.trim() ?? '',
  };
  const invoice = await tx.advertiserInvoice.create({
    data: {
      brandId,
      advertiserId: advertiser.id,
      number,
      currency: advertiser.brand.baseCurrency,
      periodFrom: input.from,
      periodTo: new Date(input.toExclusive.getTime() - 1),
      issuedAt: input.now,
      dueAt: new Date(input.now.getTime() + settings.termsDays * 86_400_000),
      lines: preview.lines as unknown as Prisma.InputJsonValue,
      totalCents: preview.totalCents,
      issuer: company as unknown as Prisma.InputJsonValue,
      customer: customer as unknown as Prisma.InputJsonValue,
      notes: settings.notes,
      footer: settings.footer,
      adjustments: preview.adjustments as unknown as Prisma.InputJsonValue,
      createdById: input.createdById,
    },
  });
  for (const b of preview.billed)
    await tx.networkConversion.update({
      where: { id: b.id },
      data: { invoiceId: invoice.id, invoicedCents: b.cents },
    });
  for (const a of preview.adjustments)
    await tx.networkConversion.update({ where: { id: a.conversionId }, data: { invoicedCents: a.to } });
  return invoice;
}

/** Cancels the advertiser's latest invoice while nothing was paid on it; its results can be billed again. */
export async function voidAdvertiserInvoice(tx: Tx, invoiceId: string, reason: string, now: Date) {
  const inv = await tx.advertiserInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
  if (inv.status === 'VOID') throw new AdvertiserInvoiceError('This invoice is already cancelled');
  if (inv.paidCents > 0)
    throw new AdvertiserInvoiceError('Money was received on this invoice: it cannot be cancelled');
  const later = await tx.advertiserInvoice.count({
    where: { advertiserId: inv.advertiserId, status: { not: 'VOID' }, issuedAt: { gt: inv.issuedAt } },
  });
  if (later) throw new AdvertiserInvoiceError('Only the advertiser’s latest invoice can be cancelled');
  await tx.networkConversion.updateMany({
    where: { invoiceId: inv.id },
    data: { invoiceId: null, invoicedCents: 0 },
  });
  for (const a of inv.adjustments as unknown as { conversionId: string; from: number }[])
    await tx.networkConversion.updateMany({ where: { id: a.conversionId }, data: { invoicedCents: a.from } });
  return tx.advertiserInvoice.update({
    where: { id: inv.id },
    data: { status: 'VOID', voidedAt: now, voidReason: reason },
  });
}

/** Records money received on an invoice; never more than is open. */
export async function recordAdvertiserPayment(
  tx: Tx,
  input: {
    invoiceId: string;
    amountCents: number;
    receivedAt: Date;
    reference: string | null;
    createdById: string | null;
  },
) {
  const inv = await tx.advertiserInvoice.findUniqueOrThrow({ where: { id: input.invoiceId } });
  if (inv.status === 'VOID') throw new AdvertiserInvoiceError('This invoice is cancelled');
  const open = inv.totalCents - inv.paidCents;
  if (open <= 0) throw new AdvertiserInvoiceError('This invoice is paid');
  if (input.amountCents <= 0) throw new AdvertiserInvoiceError('The amount must be more than zero');
  if (input.amountCents > open) throw new AdvertiserInvoiceError('That is more than is open on this invoice');
  const payment = await tx.advertiserPayment.create({
    data: {
      brandId: inv.brandId,
      advertiserId: inv.advertiserId,
      invoiceId: inv.id,
      amountCents: input.amountCents,
      receivedAt: input.receivedAt,
      reference: input.reference,
      createdById: input.createdById,
    },
  });
  const paid = inv.paidCents + input.amountCents;
  const invoice = await tx.advertiserInvoice.update({
    where: { id: inv.id },
    data: { paidCents: paid, status: paid >= inv.totalCents ? 'PAID' : 'ISSUED' },
  });
  return { payment, invoice };
}
