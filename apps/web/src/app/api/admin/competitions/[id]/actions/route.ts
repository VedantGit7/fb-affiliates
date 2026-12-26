/** Publishing, cancelling with a reason, and working the standings out now (SPEC GAM-2). */
import { runCompetitions } from '@fb/engine';
import { logger } from '@fb/telemetry/log';
import { after, type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import {
  cancelCompetition,
  competitionErrorResponse,
  findCompetition,
  notify,
  presentCompetition,
  publishCompetition,
  translations,
} from '@/lib/competitions';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export const maxDuration = 120;
const log = logger('competitions');

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('publish') }).strict(),
  z.object({ action: z.literal('refresh') }).strict(),
  z
    .object({
      action: z.literal('cancel'),
      reason: z.string().trim().min(1, 'Give a reason: partners can read it').max(500),
      reasons: translations(500),
    })
    .strict(),
]);

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const a = parsed.data;
  try {
    if (a.action === 'publish') {
      await publishCompetition(id, brandId);
      // Telling every partner and taking everybody in takes minutes with thousands of partners
      // (step 5.3): done after the answer; the worker does it too if this server stops first
      after(() =>
        runCompetitions(prisma, { id, notify }).catch((e) =>
          log.error(
            `competition ${id} not worked out after publishing: ${e instanceof Error ? e.message : e}`,
          ),
        ),
      );
    } else if (a.action === 'cancel')
      await cancelCompetition({ id, brandId, reason: a.reason, reasons: a.reasons });
    else {
      await findCompetition(id, brandId);
      await runCompetitions(prisma, { id, notify });
    }
    const competition = await presentCompetition(id, brandId);
    if (a.action !== 'refresh')
      await logAuditAction({
        request,
        action: `competition.${a.action}`,
        objectType: 'competition',
        objectId: id,
        payload: {
          name: competition.name,
          startDay: competition.startDay,
          endDay: competition.endDay,
          ...(a.action === 'cancel' && { reason: a.reason }),
        },
      });
    return NextResponse.json({ competition });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}
