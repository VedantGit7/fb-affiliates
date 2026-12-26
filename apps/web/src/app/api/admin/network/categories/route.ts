/** Offer categories, the brand's list of verticals (SET-7): add one. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { audit, bad, categoryInput, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const parsed = categoryInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  if (
    await prisma.offerCategory.findFirst({
      where: { name: { equals: parsed.data.name, mode: 'insensitive' } },
    })
  )
    return bad('There is a category with this name already', 409);
  const row = await prisma.offerCategory.create({ data: parsed.data });
  await audit(request, 'network.category.create', 'offer_category', row.id, null, parsed.data);
  return NextResponse.json({ category: row }, { status: 201 });
}
