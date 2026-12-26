/**
 * What the form's rules, saved or not, would have given over past days (SPEC GAM-2). Nothing is
 * written. Staff who see only some partners see the names of those; the totals are for everyone,
 * because the places depend on everyone.
 */
import { CompetitionError, previewCompetition } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { visibleAffiliateIds } from '@/lib/access';
import { checkDoc, competitionErrorResponse, findCompetition, parseDoc } from '@/lib/competitions';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export const maxDuration = 120;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the days to look at');
const schema = z.object({ doc: z.unknown(), from: day, to: day }).strict();

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { from, to } = parsed.data;
  try {
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0 && days <= 400))
      throw new CompetitionError(400, 'Pick a first and a last day, at most 400 days apart');
    await findCompetition(id, brandId);
    const doc = parseDoc(parsed.data.doc);
    const audience = await checkDoc(doc, brandId);
    const invited =
      doc.join === 'INVITE'
        ? await prisma.competitionEntry.findMany({
            where: { competitionId: id, status: { in: ['INVITED', 'JOINED'] } },
            select: { affiliateId: true },
          })
        : null;
    const p = await previewCompetition(prisma, {
      brandId,
      rules: doc.rules,
      startDay: from,
      endDay: to,
      timeZone: doc.timeZone,
      ...audience,
      ...(invited && { only: invited.map((i) => i.affiliateId) }),
    });
    const only = await visibleAffiliateIds(request);
    const people = await prisma.affiliate.findMany({
      where: { id: { in: p.rows.map((r) => r.affiliateId).filter((x) => !only || only.includes(x)) } },
      select: { id: true, referralCode: true, user: { select: { name: true } } },
    });
    return NextResponse.json({
      partners: p.partners,
      ranked: p.ranked,
      cents: p.cents,
      rows: p.rows.map(({ affiliateId, ...r }) => {
        const a = people.find((x) => x.id === affiliateId);
        return {
          ...r,
          partner: a ? { id: a.id, name: a.user.name, referralCode: a.referralCode } : null,
          ...(!a && { points: null, lines: [] }),
        };
      }),
    });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}
