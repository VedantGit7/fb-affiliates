/**
 * Works a finished ranking out again from the source rows, as they were known at the approval
 * (SPEC GAM-2), and says what is different, if anything. Changes nothing.
 */
import { recheckRanking } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { scopedTo, visibleAffiliateIds } from '@/lib/access';
import { competitionErrorResponse, findCompetition } from '@/lib/competitions';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export const maxDuration = 120;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await params;
  try {
    await findCompetition(id, currentBrandId(request));
    const r = await recheckRanking(prisma, id);
    const names = await prisma.competitionEntry.findMany({
      where: {
        competitionId: id,
        ...scopedTo(await visibleAffiliateIds(request)),
        AND: { affiliateId: { in: r.differences.map((d) => d.affiliateId) } },
      },
      select: { affiliateId: true, affiliate: { select: { user: { select: { name: true } } } } },
    });
    return NextResponse.json({
      checked: r.checked,
      different: r.differences.length,
      differences: r.differences.flatMap((d) => {
        const n = names.find((x) => x.affiliateId === d.affiliateId);
        return n ? [{ ...d, name: n.affiliate.user.name }] : [];
      }),
    });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}
