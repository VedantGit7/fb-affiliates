/**
 * Who is at which level (SPEC GAM-1), and staff giving a partner a level: fixed (for good or
 * until a day) or only for now, always with a reason. Staff see and change the partners in their
 * own scope.
 */
import { setLoyaltyLevel } from '@fb/engine';
import { queueLoyaltyNotice } from '@fb/mail';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope, scopedTo, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { findPlan, loyaltyErrorResponse } from '@/lib/loyalty';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const PAGE = 25;

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await params;
  const q = request.nextUrl.searchParams;
  const level = q.get('level');
  const search = q.get('q')?.trim();
  const page = Math.max(1, Number.parseInt(q.get('page') ?? '1', 10) || 1);
  try {
    await findPlan(id, currentBrandId(request));
    const where = {
      planId: id,
      toAt: null,
      ...scopedTo(await visibleAffiliateIds(request)),
      ...(level === 'none' ? { levelId: null } : level ? { levelId: level } : {}),
      ...(q.get('fixed') === '1' && { fixed: true }),
      ...(search && {
        affiliate: {
          OR: [
            { referralCode: { contains: search, mode: 'insensitive' as const } },
            { user: { name: { contains: search, mode: 'insensitive' as const } } },
            { user: { email: { contains: search, mode: 'insensitive' as const } } },
          ],
        },
      }),
    };
    const [total, rows] = await Promise.all([
      prisma.loyaltyStanding.count({ where }),
      prisma.loyaltyStanding.findMany({
        where,
        orderBy: [{ fromAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * PAGE,
        take: PAGE,
        include: {
          affiliate: { select: { referralCode: true, status: true, user: { select: { name: true } } } },
          createdBy: { select: { name: true } },
        },
      }),
    ]);
    const last = await prisma.loyaltyDecision.findMany({
      where: { planId: id, affiliateId: { in: rows.map((r) => r.affiliateId) } },
      orderBy: { decidedAt: 'desc' },
      distinct: ['affiliateId'],
    });
    const now = new Date();
    return NextResponse.json({
      total,
      page,
      pageSize: PAGE,
      partners: rows.map((r) => {
        const d = last.find((x) => x.affiliateId === r.affiliateId);
        return {
          id: r.affiliateId,
          name: r.affiliate.user.name,
          referralCode: r.affiliate.referralCode,
          status: r.affiliate.status,
          levelId: r.levelId,
          since: r.fromAt,
          cause: r.cause,
          fixed: r.fixed && (!r.fixedUntil || r.fixedUntil > now),
          fixedUntil: r.fixedUntil,
          note: r.note,
          by: r.createdBy?.name ?? null,
          last: d && { period: d.period, outcome: d.outcome, missed: d.missed, values: d.kpiValues },
        };
      }),
    });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}

const schema = z
  .object({
    affiliateId: z.string().min(1).max(60),
    /** null: no level; left out: the one they have */
    levelId: z.string().min(1).max(60).nullable().optional(),
    fixed: z.boolean(),
    until: z.coerce.date().nullish(),
    payBonus: z.boolean().default(false),
    note: z.string().trim().min(3, 'Write a reason (at least 3 characters)').max(500),
  })
  .strict();

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const p = parsed.data;
  const hidden = await denyOutOfScope(request, p.affiliateId);
  if (hidden) return hidden;
  if (p.fixed && p.until && p.until <= new Date())
    return NextResponse.json({ error: 'The last day must be later than today' }, { status: 400 });
  try {
    const plan = await findPlan(id, currentBrandId(request));
    const done = await setLoyaltyLevel(prisma, {
      planId: id,
      ...p,
      until: p.until ?? null,
      by: staffContext(request)?.userId ?? null,
      notify: queueLoyaltyNotice,
    });
    const name = (x: string | null) => plan.levels.find((l) => l.id === x)?.name ?? null;
    await logAuditAction({
      request,
      action: 'loyalty.set_level',
      objectType: 'affiliate',
      objectId: p.affiliateId,
      payload: {
        planId: id,
        plan: plan.name,
        from: name(done.fromLevelId),
        to: name(done.toLevelId),
        fixed: p.fixed,
        until: p.until ?? null,
        bonusCents: done.bonusCents,
        note: p.note,
      },
    });
    return NextResponse.json({ ...done, levelName: name(done.toLevelId) });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}
