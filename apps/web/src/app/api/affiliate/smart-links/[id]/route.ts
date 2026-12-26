/** One of the partner's own smart links (TRK-11): change it, turn it on or off, or remove it. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { removeSmartLink, SmartLinkError, smartLinkInput, updateSmartLink } from '@/lib/smart-links';

type Ctx = { params: Promise<{ id: string }> };
const limited = () => NextResponse.json({ error: 'Smart links are for the whole account' }, { status: 403 });

export async function PATCH(request: NextRequest, context: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  if (me.campaignIds) return limited();
  const { id } = await context.params;
  const parsed = smartLinkInput.partial().safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  try {
    const owner = { brandId: me.affiliate.brandId, affiliateId: me.affiliate.id };
    await updateSmartLink(prisma, owner, id, parsed.data);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof SmartLinkError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  if (me.campaignIds) return limited();
  const { id } = await context.params;
  try {
    const owner = { brandId: me.affiliate.brandId, affiliateId: me.affiliate.id };
    const r = await removeSmartLink(prisma, owner, id);
    return NextResponse.json({ removed: r.removed });
  } catch (e) {
    if (e instanceof SmartLinkError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
