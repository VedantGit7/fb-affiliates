/** One competition as the partner sees it, and joining or leaving it (GAM-2, PRT-15). */
import { CompetitionError, enterCompetition, refreshStandings } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { partnerCompetition } from '@/lib/competitions';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const gone = () => NextResponse.json({ error: 'Competition not found' }, { status: 404 });

export async function GET(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  const competition = await partnerCompetition((await params).id, me.affiliate.id, me.affiliate.brandId);
  return competition ? NextResponse.json({ competition }) : gone();
}

const schema = z.object({ action: z.enum(['join', 'leave']) }).strict();

export async function POST(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const own = { id: me.affiliate.id, brandId: me.affiliate.brandId };
  if (!(await partnerCompetition(id, own.id, own.brandId))) return gone();
  try {
    const status = await enterCompetition(prisma, { id, affiliateId: own.id, action: parsed.data.action });
    await refreshStandings(prisma, id);
    await logAuditAction({
      request,
      action: `competition.partner_${status.toLowerCase()}`,
      objectType: 'competition',
      objectId: id,
      payload: { affiliateId: own.id },
    });
    return NextResponse.json({ competition: await partnerCompetition(id, own.id, own.brandId) });
  } catch (e) {
    if (e instanceof CompetitionError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
