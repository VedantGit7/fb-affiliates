/** An advertiser's contacts: add one (one may be the main contact). */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { audit, bad, contactInput, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const adv = await prisma.advertiser.findUnique({ where: { id }, select: { id: true } });
  if (!adv) return bad('Advertiser not found', 404);
  const parsed = contactInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const row = await prisma.$transaction(async (tx) => {
    if (parsed.data.isPrimary)
      await tx.advertiserContact.updateMany({ where: { advertiserId: id }, data: { isPrimary: false } });
    return tx.advertiserContact.create({ data: { ...parsed.data, advertiserId: id } });
  });
  await audit(request, 'network.contact.create', 'advertiser_contact', row.id, null, {
    advertiserId: id,
    ...parsed.data,
  });
  return NextResponse.json({ contact: row }, { status: 201 });
}
