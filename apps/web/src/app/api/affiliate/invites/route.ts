/**
 * The partner's invite links (BEY-6): people who join with one become their sub-affiliates. A
 * limit on uses and an end date are optional.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { appUrl } from '@/lib/brand';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { inviteInput, MAX_PARTNER_INVITES, newInviteCode, presentInvite } from '@/lib/subs';

const include = { partnerGroup: { select: { name: true } } } as const;

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.subs.manage' });
  if ('response' in me) return me.response;
  const invites = await prisma.partnerInvite.findMany({
    where: { masterId: me.affiliate.id },
    include,
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  return NextResponse.json({ invites: invites.map((i) => presentInvite(i, appUrl())) });
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.subs.manage' });
  if ('response' in me) return me.response;
  const parsed = inviteInput.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const now = new Date();
  if (parsed.data.expiresAt && parsed.data.expiresAt <= now)
    return NextResponse.json({ error: 'The end date must be in the future' }, { status: 400 });
  const working = await prisma.partnerInvite.count({
    where: {
      masterId: me.affiliate.id,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
  });
  if (working >= MAX_PARTNER_INVITES)
    return NextResponse.json(
      { error: `You can have ${MAX_PARTNER_INVITES} invite links at a time; withdraw one first` },
      { status: 409 },
    );
  const invite = await prisma.partnerInvite.create({
    data: {
      brandId: me.affiliate.brandId,
      code: newInviteCode(),
      masterId: me.affiliate.id,
      label: parsed.data.label || null,
      maxUses: parsed.data.maxUses ?? null,
      expiresAt: parsed.data.expiresAt ?? null,
      createdById: me.affiliate.userId,
    },
    include,
  });
  await logAuditAction({
    request,
    action: 'partner_invite.created',
    objectType: 'PARTNER_INVITE',
    objectId: invite.id,
    payload: { master: me.affiliate.id, maxUses: invite.maxUses, expiresAt: invite.expiresAt },
  });
  return NextResponse.json({ invite: presentInvite(invite, appUrl()) }, { status: 201 });
}
