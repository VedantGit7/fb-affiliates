/**
 * The competitions a partner can take part in or took part in, and their nickname (PRT-15).
 * `?brief=1` only says whether there are any, for the menu.
 */
import { cleanNickname } from '@fb/shared/competitions';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { hasCompetitions, partnerCompetitions } from '@/lib/competitions';
import { setNickname } from '@/lib/nicknames';
import { requireAffiliate } from '@/lib/payments';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  const { id, brandId } = me.affiliate;
  if (request.nextUrl.searchParams.get('brief'))
    return NextResponse.json({ any: await hasCompetitions(id, brandId) });
  return NextResponse.json(await partnerCompetitions(id, brandId));
}

const schema = z.object({ nickname: z.string().max(60) }).strict();

/** The nickname; empty takes it away */
export async function PUT(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const raw = parsed.data.nickname.trim();
  const name = raw ? cleanNickname(raw) : null;
  if (raw && !name)
    return NextResponse.json(
      { error: 'A nickname has 2 to 24 letters, digits or spaces, and no links' },
      { status: 400 },
    );
  if (!(await setNickname(me.affiliate.id, me.affiliate.brandId, name)))
    return NextResponse.json(
      { error: 'Another partner has this nickname. Pick a different one.' },
      { status: 409 },
    );
  await logAuditAction({
    request,
    action: 'affiliate.nickname',
    objectType: 'affiliate',
    objectId: me.affiliate.id,
    payload: { nickname: name },
  });
  return NextResponse.json({ nickname: name });
}
