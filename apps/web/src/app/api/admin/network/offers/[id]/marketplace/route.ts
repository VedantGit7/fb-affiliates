/**
 * How an offer shows in the partners' marketplace (NET-3): how partners join it (at once, asking
 * and let in at once, or asking and staff decide), its texts per portal language, what its card
 * shows and the questions asked when applying. Audited with before and after.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { audit, bad, firstIssue, marketplaceInput } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.offer.findUnique({
    where: { id },
    select: { joining: true, portalTexts: true, shows: true, questions: true },
  });
  if (!before) return bad('Offer not found', 404);
  const parsed = marketplaceInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const data = {
    joining: parsed.data.joining,
    portalTexts: parsed.data.portalTexts as object,
    shows: parsed.data.shows,
    questions: parsed.data.questions as object[],
  };
  await prisma.offer.update({ where: { id }, data });
  await audit(request, 'network.offer_marketplace_changed', 'OFFER', id, before, data);
  return NextResponse.json({ ok: true });
}
