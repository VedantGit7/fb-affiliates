/**
 * Advertiser invoices (NET-6): the list with what was billed, paid and is open, and making one.
 * Making one is previewed first (POST without `confirm`): the lines and total it would bill.
 * With `confirm: true` it is issued, numbered and its results marked billed. Audited.
 */
import { AdvertiserInvoiceError, issueAdvertiserInvoice, previewAdvertiserInvoice } from '@fb/engine';
import { invoiceOpenCents } from '@fb/shared/offers';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const input = z
  .object({
    advertiserId: z.string().min(1).max(40),
    from: z.string().regex(DAY, 'Pick the first day'),
    to: z.string().regex(DAY, 'Pick the last day'),
    confirm: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.to >= v.from, { message: 'The last day is before the first', path: ['to'] });

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'network.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const q = request.nextUrl.searchParams;
  const status = ['ISSUED', 'PAID', 'VOID'].find((s) => s === q.get('status')) as
    | 'ISSUED'
    | 'PAID'
    | 'VOID'
    | undefined;
  const [rows, brand] = await Promise.all([
    prisma.advertiserInvoice.findMany({
      where: {
        ...(status && { status }),
        ...(q.get('advertiserId') && { advertiserId: q.get('advertiserId') as string }),
      },
      orderBy: { issuedAt: 'desc' },
      take: 500,
      include: {
        advertiser: { select: { id: true, name: true } },
        payments: { orderBy: { receivedAt: 'asc' } },
        _count: { select: { conversions: true } },
      },
    }),
    prisma.brand.findUniqueOrThrow({ where: { id: brandNow() }, select: { baseCurrency: true } }),
  ]);
  const now = new Date();
  const live = rows.filter((r) => r.status !== 'VOID');
  return NextResponse.json({
    currency: brand.baseCurrency,
    totals: {
      billedCents: live.reduce((s, r) => s + r.totalCents, 0),
      paidCents: live.reduce((s, r) => s + r.paidCents, 0),
      openCents: live.reduce((s, r) => s + invoiceOpenCents(r), 0),
      overdueCents: live
        .filter((r) => r.status === 'ISSUED' && r.dueAt < now)
        .reduce((s, r) => s + invoiceOpenCents(r), 0),
    },
    invoices: rows.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      advertiser: r.advertiser,
      periodFrom: r.periodFrom,
      periodTo: r.periodTo,
      issuedAt: r.issuedAt,
      dueAt: r.dueAt,
      totalCents: r.totalCents,
      paidCents: r.paidCents,
      openCents: invoiceOpenCents(r),
      overdue: r.status === 'ISSUED' && r.dueAt < now,
      results: r._count.conversions,
      lines: r.lines,
      voidReason: r.voidReason,
      payments: r.payments.map((p) => ({
        id: p.id,
        amountCents: p.amountCents,
        receivedAt: p.receivedAt,
        reference: p.reference,
      })),
    })),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'network.billing');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const { advertiserId, confirm } = parsed.data;
  if (!(await prisma.advertiser.findUnique({ where: { id: advertiserId }, select: { id: true } })))
    return bad('Pick one of the advertisers');
  const from = new Date(`${parsed.data.from}T00:00:00Z`);
  const toExclusive = new Date(new Date(`${parsed.data.to}T00:00:00Z`).getTime() + 86_400_000);
  if (!confirm) {
    const preview = await previewAdvertiserInvoice(prisma, advertiserId, from, toExclusive);
    return NextResponse.json({
      preview: { lines: preview.lines, totalCents: preview.totalCents, results: preview.billed.length },
    });
  }
  try {
    const invoice = await prisma.$transaction((tx) =>
      issueAdvertiserInvoice(tx, {
        advertiserId,
        from,
        toExclusive,
        now: new Date(),
        createdById: staffContext(request)?.userId ?? null,
      }),
    );
    await audit(request, 'network.advertiser_invoice_issued', 'ADVERTISER_INVOICE', invoice.id, null, {
      number: invoice.number,
      advertiserId,
      totalCents: invoice.totalCents,
      from: parsed.data.from,
      to: parsed.data.to,
    });
    return NextResponse.json({ ok: true, id: invoice.id, number: invoice.number }, { status: 201 });
  } catch (e) {
    if (e instanceof AdvertiserInvoiceError) return bad(e.message, 409);
    throw e;
  }
}
