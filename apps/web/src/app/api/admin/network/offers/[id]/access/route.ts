/** Partners let into a private offer: let one in (by partner code) or take them out. */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const input = z.object({ referralCode: z.string().trim().min(1, 'Give the partner code').max(64) }).strict();

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  if (!(await prisma.offer.findUnique({ where: { id }, select: { id: true } })))
    return bad('Offer not found', 404);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const affiliate = await prisma.affiliate.findFirst({
    where: { referralCode: { equals: parsed.data.referralCode, mode: 'insensitive' } },
    select: { id: true, referralCode: true },
  });
  if (!affiliate) return bad('No partner of this brand has this code', 404);
  await prisma.offerAccess.upsert({
    where: { offerId_affiliateId: { offerId: id, affiliateId: affiliate.id } },
    create: { offerId: id, affiliateId: affiliate.id, grantedById: staffContext(request)?.userId ?? null },
    update: {},
  });
  await audit(request, 'network.access.grant', 'offer', id, null, {
    affiliateId: affiliate.id,
    referralCode: affiliate.referralCode,
  });
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const affiliateId = request.nextUrl.searchParams.get('affiliateId') ?? '';
  const r = await prisma.offerAccess.deleteMany({ where: { offerId: id, affiliateId } });
  if (!r.count) return bad('This partner is not let into the offer', 404);
  await audit(request, 'network.access.revoke', 'offer', id, { affiliateId }, null);
  return NextResponse.json({ ok: true });
}
