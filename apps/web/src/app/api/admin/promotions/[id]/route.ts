/**
 * One boost or bounty (SPEC BEY-13): change, archive or delete it. Once it has paid, only its
 * name, description, end and status change, and it can be archived but not deleted (its
 * commissions point at it).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { PAID_FIELDS_LOCKED, presentPromotion, updatePromotionSchema } from '@/lib/promotions';
import { promotionStats, resolveAffiliates } from '@/lib/promotions-db';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const parsed = updatePromotionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  const patch = parsed.data;
  const current = await prisma.promotion.findUnique({ where: { id } });
  if (!current) return NextResponse.json({ error: 'Promotion not found' }, { status: 404 });
  const paid = await prisma.commission.count({ where: { promotionId: id } });
  const locked = PAID_FIELDS_LOCKED.filter((f) => patch[f] !== undefined);
  if (paid && locked.length)
    return NextResponse.json(
      {
        error: `It has paid ${paid} commission${paid > 1 ? 's' : ''}: only the name, description and end can change`,
      },
      { status: 409 },
    );
  const startsAt = patch.startsAt ?? current.startsAt;
  const endsAt = patch.endsAt ?? current.endsAt;
  if (endsAt <= startsAt) return NextResponse.json({ error: 'it must end after it starts' }, { status: 400 });
  const boost = current.kind === 'BOOST';
  const revShare = patch.revSharePercent !== undefined ? patch.revSharePercent : current.revSharePercent;
  const cpa = patch.cpaCents !== undefined ? patch.cpaCents : current.cpaCents;
  if (boost && revShare == null && cpa == null)
    return NextResponse.json(
      { error: 'a boost needs extra RevShare points or an extra CPA amount' },
      { status: 400 },
    );
  let affiliateIds: string[] | undefined;
  if (patch.affiliates) {
    const r = await resolveAffiliates(patch.affiliates);
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
    affiliateIds = r.ids;
  }
  const row = await prisma.promotion.update({
    where: { id },
    data: {
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description ?? null }),
      ...(patch.startsAt && { startsAt: patch.startsAt }),
      ...(patch.endsAt && { endsAt: patch.endsAt }),
      ...(affiliateIds && { affiliateIds }),
      ...(patch.partnerGroupIds && { partnerGroupIds: [...new Set(patch.partnerGroupIds)] }),
      ...(boost && patch.revSharePercent !== undefined && { revSharePercent: patch.revSharePercent }),
      ...(boost && patch.cpaCents !== undefined && { cpaCents: patch.cpaCents }),
      ...(!boost && patch.target !== undefined && { target: patch.target }),
      ...(!boost && patch.amountCents !== undefined && { amountCents: patch.amountCents }),
      ...(patch.status && { status: patch.status }),
    },
    include: { createdBy: { select: { name: true } } },
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'promotion.update',
    objectType: 'promotion',
    objectId: id,
    payload: { changed: Object.keys(patch), status: row.status },
  });
  const { stats, names } = await promotionStats([row]);
  return NextResponse.json({
    promotion: presentPromotion(row, stats.get(row.id) ?? { commissions: 0, paidCents: 0, awards: 0 }, names),
  });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const current = await prisma.promotion.findUnique({ where: { id } });
  if (!current) return NextResponse.json({ error: 'Promotion not found' }, { status: 404 });
  const paid = await prisma.commission.count({ where: { promotionId: id } });
  if (paid)
    return NextResponse.json(
      { error: `It has paid ${paid} commission${paid > 1 ? 's' : ''}: archive it instead` },
      { status: 409 },
    );
  await prisma.promotion.delete({ where: { id } });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'promotion.delete',
    objectType: 'promotion',
    objectId: id,
    payload: { kind: current.kind, name: current.name },
  });
  return NextResponse.json({ ok: true });
}
