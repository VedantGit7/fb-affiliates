/** Competitions (SPEC GAM-2): the list with what the form needs, and a new one (a draft). */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import {
  competitionErrorResponse,
  competitionInclude,
  createCompetition,
  presentCompetition,
  presentCompetitions,
  secondPerson,
} from '@/lib/competitions';
import { currentBrandId } from '@/lib/current-brand';
import { offeredLanguages } from '@/lib/languages';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const [rows, groups, languages, second] = await Promise.all([
    prisma.competition.findMany({
      where: { brandId },
      include: competitionInclude,
      orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    }),
    prisma.partnerGroup.findMany({
      where: { brandId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    offeredLanguages(),
    secondPerson(),
  ]);
  return NextResponse.json({
    competitions: await presentCompetitions(rows),
    groups,
    languages,
    secondPerson: second,
  });
}

const createSchema = z.object({ copyOf: z.string().max(60).nullish() }).strict();

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  try {
    const id = await createCompetition({
      brandId,
      by: staffContext(request)?.userId ?? null,
      ...parsed.data,
    });
    const competition = await presentCompetition(id, brandId);
    await logAuditAction({
      request,
      action: 'competition.create',
      objectType: 'competition',
      objectId: id,
      payload: { name: competition.name, copyOf: parsed.data.copyOf ?? null },
    });
    return NextResponse.json({ competition }, { status: 201 });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}
