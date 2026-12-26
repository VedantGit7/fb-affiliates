/** The competitions a partner is in, with their place, points and prize (SPEC GAM-2). */
import { competitionState } from '@fb/engine';
import { fillTitle } from '@fb/shared/competitions';
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await params;
  const hidden = await denyOutOfScope(request, id);
  if (hidden) return hidden;
  const rows = await prisma.competitionEntry.findMany({
    where: { affiliateId: id },
    orderBy: { competition: { startsAt: 'desc' } },
    take: 12,
    include: { competition: true },
  });
  const now = new Date();
  return NextResponse.json({
    competitions: rows.map((e) => ({
      id: e.competitionId,
      title: fillTitle(e.competition.name, e.competition, 'en-GB'),
      state: competitionState(e.competition, now),
      startDay: e.competition.startDay,
      endDay: e.competition.endDay,
      status: e.status,
      place: e.place,
      points: Number(e.points),
      prizeCents: e.prizeCents,
    })),
  });
}
