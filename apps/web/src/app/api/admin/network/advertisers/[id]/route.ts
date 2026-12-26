/**
 * One advertiser (NET-1): its details, own fields, caps, contacts, offers, the Events API
 * connections it reports results through, and this month's results and margin.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import {
  advertiserInput,
  audit,
  bad,
  checkedFields,
  conversionTotals,
  firstIssue,
  money2,
  networkLists,
  statusKnown,
} from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const EDITABLE = [
  'name',
  'companyName',
  'website',
  'status',
  'notes',
  'customFields',
  'dailyCap',
  'monthlyCap',
  'monthlyBudgetCents',
  'billingAddress',
  'billingEmail',
  'taxId',
] as const;

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const a = await prisma.advertiser.findUnique({
    where: { id },
    include: {
      contacts: { orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }] },
      offers: { orderBy: { name: 'asc' }, select: { id: true, name: true, status: true, visibility: true } },
      connectors: {
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, status: true, lastSyncAt: true },
      },
    },
  });
  if (!a) return bad('Advertiser not found', 404);
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const [rows, lists, brand] = await Promise.all([
    prisma.networkConversion.findMany({ where: { advertiserId: id, occurredAt: { gte: monthStart } } }),
    networkLists(),
    prisma.brand.findUniqueOrThrow({ where: { id: brandNow() }, select: { baseCurrency: true } }),
  ]);
  return NextResponse.json({
    currency: brand.baseCurrency,
    statuses: lists.statuses,
    fields: lists.fields,
    advertiser: {
      id: a.id,
      name: a.name,
      companyName: a.companyName,
      website: a.website,
      status: a.status,
      notes: a.notes,
      customFields: a.customFields,
      dailyCap: a.dailyCap,
      monthlyCap: a.monthlyCap,
      monthlyBudget: money2(a.monthlyBudgetCents),
      billingAddress: a.billingAddress,
      billingEmail: a.billingEmail,
      taxId: a.taxId,
      contacts: a.contacts,
      offers: a.offers,
      connectors: a.connectors,
    },
    month: conversionTotals(rows),
  });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.advertiser.findUnique({ where: { id } });
  if (!before) return bad('Advertiser not found', 404);
  const parsed = advertiserInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const { monthlyBudget, customFields, ...rest } = parsed.data;
  if (!(await statusKnown(rest.status))) return bad('Pick one of the advertiser statuses');
  const fields = await checkedFields(customFields);
  if (!fields.ok) return bad(fields.error);
  const clash = await prisma.advertiser.findFirst({
    where: { id: { not: id }, name: { equals: rest.name, mode: 'insensitive' } },
  });
  if (clash) return bad('There is an advertiser with this name already', 409);
  const next = { ...rest, monthlyBudgetCents: monthlyBudget ?? null, customFields: fields.values };
  const changed = EDITABLE.filter(
    (k) => JSON.stringify((next as Record<string, unknown>)[k] ?? null) !== JSON.stringify(before[k] ?? null),
  );
  if (changed.length) {
    await prisma.advertiser.update({ where: { id }, data: next });
    await audit(
      request,
      'network.advertiser.update',
      'advertiser',
      id,
      Object.fromEntries(changed.map((k) => [k, before[k]])),
      Object.fromEntries(changed.map((k) => [k, (next as Record<string, unknown>)[k] ?? null])),
    );
  }
  return NextResponse.json({ ok: true, changed });
}
