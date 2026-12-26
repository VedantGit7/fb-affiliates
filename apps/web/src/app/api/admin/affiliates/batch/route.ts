/**
 * Actions on several partners at once from the partners grid: change status (the approval
 * queue's "Approve selected"), assign a manager, add or remove a tag, move to a group, give them a
 * plan of their own from a date (ADM-10).
 * Each partner is changed on its own, so one that cannot move does not stop the others.
 * Refferq's batch delete is gone: a partner is closed by terminating them.
 */
import { normaliseTag, PARTNER_STATUSES } from '@fb/shared/partners';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { changePartnerStatus, emailStatusChange, setPartnerGroup, setPartnerManager } from '@/lib/partners';
import { requirePermission } from '@/lib/permissions';
import { targetWhere } from '@/lib/plans';
import { createPlanAssignment } from '@/lib/plans-db';
import { prisma } from '@/lib/prisma';

const ids = z.array(z.string().min(1).max(40)).min(1, 'Select at least one partner').max(500);
const input = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('changeStatus'),
    affiliateIds: ids,
    status: z.enum(PARTNER_STATUSES),
    reason: z.string().trim().max(500).optional().nullable(),
  }),
  z.object({ action: z.literal('setManager'), affiliateIds: ids, managerId: z.string().max(40).nullable() }),
  z.object({ action: z.literal('addTag'), affiliateIds: ids, tag: z.string().max(64) }),
  z.object({ action: z.literal('removeTag'), affiliateIds: ids, tag: z.string().max(64) }),
  z.object({ action: z.literal('changeGroup'), affiliateIds: ids, groupId: z.string().max(40).nullable() }),
  z.object({
    action: z.literal('assignPlan'),
    affiliateIds: ids,
    planId: z.string().min(1).max(40),
    effectiveFrom: z.coerce.date(),
    appliesToExisting: z.boolean().default(false),
  }),
]);

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const parsed = input.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const body = parsed.data;
  const visible = await visibleAffiliateIds(request);
  if (body.affiliateIds.some((id) => !inScope(visible, id)))
    return NextResponse.json({ error: 'One of the partners is not in your data scope' }, { status: 404 });
  const actorId = request.headers.get('x-user-id')!;
  const failed: { affiliateId: string; error: string }[] = [];
  let changed = 0;

  switch (body.action) {
    case 'changeStatus': {
      // Approving, rejecting or suspending needs its own permission (risk can, marketing cannot)
      const cannot = requirePermission(request, 'affiliates.approve');
      if (cannot) return cannot;
      for (const affiliateId of body.affiliateIds) {
        const r = await changePartnerStatus(prisma, {
          affiliateId,
          to: body.status,
          reason: body.reason,
          actorId,
        });
        if (!r.ok) {
          failed.push({ affiliateId, error: r.error ?? 'Not changed' });
          continue;
        }
        changed++;
        await emailStatusChange(r, body.status);
      }
      break;
    }
    case 'setManager':
      for (const affiliateId of body.affiliateIds) {
        const r = await setPartnerManager(prisma, { affiliateId, managerId: body.managerId, actorId });
        if (!r.ok) failed.push({ affiliateId, error: r.error ?? 'Not changed' });
        else if (r.changed) changed++;
        // An invalid manager fails for everyone: stop after the first
        if (!r.ok && r.error !== 'Partner not found') break;
      }
      break;
    case 'addTag':
    case 'removeTag': {
      const tag = normaliseTag(body.tag);
      if (!tag) return NextResponse.json({ error: `Not a valid tag: ${body.tag}` }, { status: 400 });
      if (body.action === 'addTag') {
        changed = await prisma.$executeRaw`
          UPDATE affiliates SET tags = array_append(tags, ${tag}), updated_at = now()
          WHERE id = ANY(${body.affiliateIds}) AND NOT (${tag} = ANY(tags)) AND cardinality(tags) < 20`;
      } else {
        changed = await prisma.$executeRaw`
          UPDATE affiliates SET tags = array_remove(tags, ${tag}), updated_at = now()
          WHERE id = ANY(${body.affiliateIds}) AND ${tag} = ANY(tags)`;
      }
      break;
    }
    case 'assignPlan': {
      // A plan of their own for each partner, from a date (COM-5)
      const cannot = requirePermission(request, 'plans.manage');
      if (cannot) return cannot;
      const plan = await prisma.commissionPlan.findFirst({
        where: { id: body.planId, brandId: brandNow(), status: 'ACTIVE' },
        select: { id: true },
      });
      if (!plan) return NextResponse.json({ error: 'Choose an active plan' }, { status: 400 });
      for (const affiliateId of body.affiliateIds) {
        const r = await createPlanAssignment({
          planId: plan.id,
          where: targetWhere('affiliate', affiliateId),
          effectiveFrom: body.effectiveFrom,
          appliesToExisting: body.appliesToExisting,
          staffId: actorId,
        });
        if ('error' in r) failed.push({ affiliateId, error: r.error ?? 'Not assigned' });
        else changed++;
      }
      break;
    }
    case 'changeGroup':
      for (const affiliateId of body.affiliateIds) {
        const r = await setPartnerGroup(prisma, affiliateId, body.groupId).catch(() => ({
          ok: false as const,
          error: 'Partner not found',
        }));
        if (!r.ok) failed.push({ affiliateId, error: r.error });
        else changed++;
      }
      break;
  }

  await logAuditAction({
    request,
    actorId,
    action: `PARTNERS_BATCH_${body.action.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`,
    objectType: 'AFFILIATE',
    objectId: 'BATCH',
    payload: { ...body, changed, failed: failed.length },
  });
  return NextResponse.json({ ok: true, changed, failed });
}
