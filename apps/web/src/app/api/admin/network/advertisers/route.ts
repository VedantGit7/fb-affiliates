/** Advertisers (NET-1): add one, with its status, caps and its own fields. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { advertiserInput, audit, bad, checkedFields, firstIssue, statusKnown } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const parsed = advertiserInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const { monthlyBudget, customFields, ...rest } = parsed.data;
  if (!(await statusKnown(rest.status))) return bad('Pick one of the advertiser statuses');
  const fields = await checkedFields(customFields);
  if (!fields.ok) return bad(fields.error);
  if (await prisma.advertiser.findFirst({ where: { name: { equals: rest.name, mode: 'insensitive' } } }))
    return bad('There is an advertiser with this name already', 409);
  const row = await prisma.advertiser.create({
    data: { ...rest, monthlyBudgetCents: monthlyBudget ?? null, customFields: fields.values },
  });
  await audit(request, 'network.advertiser.create', 'advertiser', row.id, null, {
    ...rest,
    monthlyBudgetCents: row.monthlyBudgetCents,
    customFields: fields.values,
  });
  return NextResponse.json({ advertiser: { id: row.id } }, { status: 201 });
}
