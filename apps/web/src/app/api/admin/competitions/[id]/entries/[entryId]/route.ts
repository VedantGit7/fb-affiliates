/**
 * One partner in a competition (SPEC GAM-2): disqualify them or take them back in, take points off
 * or give them back, change the nickname others see, and note that a described prize was handed
 * over. What the partner reads needs a reason.
 */
import { addPenalty, CompetitionError, refreshStandings, removePenalty, setDisqualified } from '@fb/engine';
import { cleanNickname } from '@fb/shared/competitions';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { competitionErrorResponse, findCompetition, notify, translations } from '@/lib/competitions';
import { currentBrandId } from '@/lib/current-brand';
import { setNickname } from '@/lib/nicknames';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const reason = z.string().trim().min(1, 'Give a reason: the partner can read it').max(500);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('disqualify'), reason, reasons: translations(500) }).strict(),
  z.object({ action: z.literal('reinstate') }).strict(),
  z
    .object({
      action: z.literal('penalty'),
      /** Hundredths of a point */
      points: z.number().int().min(1, 'Enter the points to take off, above 0').max(1_000_000_000),
      reason,
      reasons: translations(500),
    })
    .strict(),
  z.object({ action: z.literal('remove_penalty'), penaltyId: z.string().min(1).max(60) }).strict(),
  z.object({ action: z.literal('nickname'), nickname: z.string().max(60).nullable() }).strict(),
  z
    .object({
      action: z.literal('given'),
      given: z.boolean(),
      note: z.string().trim().max(500).nullish(),
    })
    .strict(),
]);

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; entryId: string }> },
) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const { id, entryId } = await params;
  const brandId = currentBrandId(request);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const a = parsed.data;
  const by = staffContext(request)?.userId ?? null;
  try {
    const c = await findCompetition(id, brandId);
    const entry = await prisma.competitionEntry.findFirst({
      where: { id: entryId, competitionId: id },
      include: { affiliate: { select: { nickname: true } }, penalties: { select: { id: true } } },
    });
    if (!entry) throw new CompetitionError(404, 'That partner is not in this competition');
    const hidden = await denyOutOfScope(request, entry.affiliateId);
    if (hidden) return hidden;
    const details: Record<string, unknown> = {};
    switch (a.action) {
      case 'disqualify':
        await setDisqualified(prisma, {
          id,
          entryId,
          out: true,
          reason: a.reason,
          reasons: a.reasons,
          by,
          notify,
        });
        details.reason = a.reason;
        break;
      case 'reinstate':
        await setDisqualified(prisma, { id, entryId, out: false, by });
        details.reasonBefore = entry.reason;
        break;
      case 'penalty':
        await addPenalty(prisma, { id, entryId, points: a.points, reason: a.reason, reasons: a.reasons, by });
        Object.assign(details, { points: a.points / 100, reason: a.reason });
        break;
      case 'remove_penalty': {
        // Only this partner's: the scope check above was for them
        if (!entry.penalties.some((p) => p.id === a.penaltyId))
          throw new CompetitionError(404, 'Penalty not found');
        const p = await removePenalty(prisma, { id, penaltyId: a.penaltyId, by });
        Object.assign(details, { points: p.points / 100, reason: p.reason });
        break;
      }
      case 'nickname': {
        const name = a.nickname?.trim() ? cleanNickname(a.nickname) : null;
        if (a.nickname?.trim() && !name)
          throw new CompetitionError(400, 'A nickname has 2 to 24 letters, digits or spaces, and no links');
        if (!(await setNickname(entry.affiliateId, brandId, name)))
          throw new CompetitionError(409, 'Another partner has this nickname');
        Object.assign(details, { from: entry.affiliate.nickname, to: name });
        break;
      }
      case 'given': {
        if (c.status !== 'FINISHED' || !entry.prizeId)
          throw new CompetitionError(409, 'Only a described prize that was approved can be handed over');
        await prisma.competitionEntry.update({
          where: { id: entryId },
          data: a.given
            ? { prizeGivenAt: new Date(), prizeGivenById: by, prizeNote: a.note || null }
            : { prizeGivenAt: null, prizeGivenById: null, prizeNote: null },
        });
        Object.assign(details, { given: a.given, note: a.note ?? null });
        break;
      }
    }
    if (a.action !== 'nickname' && a.action !== 'given') await refreshStandings(prisma, id);
    await logAuditAction({
      request,
      action: `competition.${a.action}`,
      objectType: 'competition',
      objectId: id,
      payload: { name: c.name, affiliateId: entry.affiliateId, ...details },
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}
