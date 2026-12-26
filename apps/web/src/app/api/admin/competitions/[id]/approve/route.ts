/**
 * Approving a ranking and its prizes (SPEC GAM-2). The key names the ranking the person looked at:
 * when a refund or a review has changed it since, nothing is paid and the new one is shown. With
 * "changes need a second person" on, the first approval asks and someone else's pays. The prizes
 * concern every partner, so only staff who see all partners can approve them.
 */
import { approvePrizes } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import {
  competitionErrorResponse,
  findCompetition,
  notify,
  presentCompetition,
  secondPerson,
} from '@/lib/competitions';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export const maxDuration = 120;

const schema = z
  .object({ key: z.string().min(1).max(64), note: z.string().trim().max(500).nullish() })
  .strict();

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.approve');
  if (denied) return denied;
  if ((await visibleAffiliateIds(request)) !== null)
    return NextResponse.json(
      { error: 'Only staff who see every partner can approve a ranking' },
      { status: 403 },
    );
  const brandId = currentBrandId(request);
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  try {
    await findCompetition(id, brandId);
    const r = await approvePrizes(prisma, {
      id,
      key: parsed.data.key,
      note: parsed.data.note,
      by: staffContext(request)?.userId ?? null,
      second: await secondPerson(),
      notify,
    });
    const competition = await presentCompetition(id, brandId);
    await logAuditAction({
      request,
      action: r.result === 'approved' ? 'competition.approve' : 'competition.request_approval',
      objectType: 'competition',
      objectId: id,
      payload: {
        name: competition.name,
        ranking: parsed.data.key,
        prizes: r.commissions,
        amountCents: r.cents,
        note: parsed.data.note ?? null,
      },
    });
    return NextResponse.json({ competition, ...r });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}
