/**
 * The splits a partner sets for their own subs (MT-4, see lib/master-splits): GET what they
 * chose and what applies to each sub; POST one change ({ action: 'all' | 'group' | 'deleteGroup'
 * | 'subs', … }). Behind the portal's Sub-affiliates permission; every change is audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { ChoiceError, changeChoices, choiceInput, splitChoices } from '@/lib/master-splits';
import { requireAffiliate } from '@/lib/payments';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.subs.manage' });
  if ('response' in me) return me.response;
  return NextResponse.json(await splitChoices(me.affiliate.id));
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.subs.manage' });
  if ('response' in me) return me.response;
  const parsed = choiceInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const actorUserId = request.headers.get('x-user-id')!;
  try {
    const changes = await changeChoices({ masterId: me.affiliate.id, actorUserId, change: parsed.data });
    await logAuditAction({
      request,
      actorId: actorUserId,
      action: 'partner.sub_splits_changed',
      objectType: 'AFFILIATE',
      objectId: me.affiliate.id,
      payload: {
        ...parsed.data,
        changed: changes.slice(0, 200),
        ...(me.memberId && { teamMemberId: me.memberId }),
      },
    });
    return NextResponse.json({ ...(await splitChoices(me.affiliate.id)), changed: changes.length });
  } catch (e) {
    if (e instanceof ChoiceError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
