/**
 * Who takes part, with points, place and prize (SPEC GAM-2), and staff inviting partners or putting
 * them in. Staff see and add the partners in their own scope.
 */
import { addEntries, refreshStandings } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { scopedTo, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { competitionErrorResponse, findCompetition, notify } from '@/lib/competitions';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { resolveAffiliates } from '@/lib/promotions-db';

type Ctx = { params: Promise<{ id: string }> };
const PAGE = 50;
const STATUSES = ['INVITED', 'JOINED', 'DECLINED', 'LEFT', 'DISQUALIFIED'] as const;

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await params;
  const q = request.nextUrl.searchParams;
  const search = q.get('q')?.trim();
  const status = STATUSES.find((s) => s === q.get('status'));
  const page = Math.max(1, Number.parseInt(q.get('page') ?? '1', 10) || 1);
  try {
    await findCompetition(id, currentBrandId(request));
    const where = {
      competitionId: id,
      ...scopedTo(await visibleAffiliateIds(request)),
      ...(status && { status }),
      ...(search && {
        affiliate: {
          OR: [
            { referralCode: { contains: search, mode: 'insensitive' as const } },
            { nickname: { contains: search, mode: 'insensitive' as const } },
            { user: { name: { contains: search, mode: 'insensitive' as const } } },
            { user: { email: { contains: search, mode: 'insensitive' as const } } },
          ],
        },
      }),
    };
    const [total, rows] = await Promise.all([
      prisma.competitionEntry.count({ where }),
      prisma.competitionEntry.findMany({
        where,
        orderBy: [{ place: { sort: 'asc', nulls: 'last' } }, { points: 'desc' }, { number: 'asc' }],
        skip: (page - 1) * PAGE,
        take: PAGE,
        include: {
          affiliate: {
            select: { referralCode: true, nickname: true, status: true, user: { select: { name: true } } },
          },
          decidedBy: { select: { name: true } },
          prizeGivenBy: { select: { name: true } },
          penalties: {
            orderBy: { createdAt: 'asc' },
            include: { createdBy: { select: { name: true } }, removedBy: { select: { name: true } } },
          },
        },
      }),
    ]);
    const paid = await prisma.commission.findMany({
      where: { competitionId: id, affiliateId: { in: rows.map((r) => r.affiliateId) } },
      select: { affiliateId: true, status: true },
    });
    return NextResponse.json({
      total,
      page,
      pageSize: PAGE,
      entries: rows.map((e) => ({
        id: e.id,
        partner: {
          id: e.affiliateId,
          name: e.affiliate.user.name,
          referralCode: e.affiliate.referralCode,
          nickname: e.affiliate.nickname,
          active: e.affiliate.status === 'ACTIVE',
        },
        number: e.number,
        status: e.status,
        joinedAt: e.joinedAt,
        reason: e.reason,
        decidedBy: e.decidedBy?.name ?? null,
        decidedAt: e.decidedAt,
        values: e.kpiValues as Record<string, number>,
        earned: Number(e.earnedPoints),
        penalty: Number(e.penaltyPoints),
        points: Number(e.points),
        lastResultAt: e.lastResultAt,
        place: e.place,
        tied: e.tied,
        prizeCents: e.prizeCents,
        prizeId: e.prizeId,
        commission: paid.find((p) => p.affiliateId === e.affiliateId)?.status ?? null,
        given: e.prizeGivenAt
          ? { at: e.prizeGivenAt, by: e.prizeGivenBy?.name ?? null, note: e.prizeNote }
          : null,
        penalties: e.penalties.map((p) => ({
          id: p.id,
          points: p.points,
          reason: p.reason,
          by: p.createdBy?.name ?? null,
          at: p.createdAt,
          removedAt: p.removedAt,
          removedBy: p.removedBy?.name ?? null,
        })),
      })),
    });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}

const addSchema = z
  .object({
    partners: z.array(z.string().trim().min(1).max(64)).min(1, 'Name at least one partner').max(500),
  })
  .strict();

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const { id } = await params;
  const parsed = addSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  try {
    const c = await findCompetition(id, currentBrandId(request));
    const found = await resolveAffiliates(parsed.data.partners);
    if ('error' in found) return NextResponse.json({ error: found.error }, { status: 400 });
    const only = await visibleAffiliateIds(request);
    if (only && found.ids.some((x) => !only.includes(x)))
      return NextResponse.json({ error: 'You can only add partners you can see' }, { status: 403 });
    const added = await addEntries(prisma, { id, affiliateIds: found.ids, notify });
    if (added.length) {
      await refreshStandings(prisma, id);
      await logAuditAction({
        request,
        action: c.join === 'INVITE' ? 'competition.invite' : 'competition.add_partners',
        objectType: 'competition',
        objectId: id,
        payload: { name: c.name, affiliateIds: added },
      });
    }
    return NextResponse.json({ added: added.length });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}
