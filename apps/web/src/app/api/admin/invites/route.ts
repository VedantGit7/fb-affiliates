/**
 * Invite links (BEY-6): staff invites (optionally approved straight away and put in a group, or
 * made on a partner's behalf so the new partner becomes their sub) and the partners' own.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { appUrl } from '@/lib/brand';
import { brandNow } from '@/lib/brand-context';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { newInviteCode, presentInvite, staffInviteInput } from '@/lib/subs';

const include = {
  partnerGroup: { select: { name: true } },
  master: { select: { referralCode: true } },
} as const;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const who = request.nextUrl.searchParams.get('who');
  const visible = await visibleAffiliateIds(request);
  const [invites, groups] = await Promise.all([
    prisma.partnerInvite.findMany({
      where: {
        brandId: brandNow(),
        ...(who === 'staff' && { masterId: null }),
        ...(who === 'partners' && { masterId: { not: null } }),
        // Staff with a data scope see their partners' invites and the ones they made
        ...(visible && {
          OR: [{ masterId: { in: visible } }, { createdById: request.headers.get('x-user-id') ?? '' }],
        }),
      },
      include,
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    prisma.partnerGroup.findMany({ where: { brandId: brandNow() }, select: { id: true, name: true } }),
  ]);
  return NextResponse.json({ invites: invites.map((i) => presentInvite(i, appUrl())), groups });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = staffInviteInput.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const d = parsed.data;
  if (d.expiresAt && d.expiresAt <= new Date())
    return NextResponse.json({ error: 'The end date must be in the future' }, { status: 400 });
  if (d.autoApprove && !can(request, 'affiliates.approve'))
    return NextResponse.json(
      { error: 'Approving people straight away needs the permission to approve partners' },
      { status: 403 },
    );
  const master = d.masterCode
    ? await prisma.affiliate.findFirst({
        where: { referralCode: { equals: d.masterCode, mode: 'insensitive' } },
        select: { id: true },
      })
    : null;
  if ((d.masterCode && !master) || (master && !inScope(await visibleAffiliateIds(request), master.id)))
    return NextResponse.json({ error: `No partner with the code ${d.masterCode}` }, { status: 404 });
  if (master && (d.autoApprove || d.partnerGroupId))
    return NextResponse.json(
      { error: 'An invite on a partner’s behalf cannot approve people or choose their group' },
      { status: 400 },
    );
  if (d.partnerGroupId && !(await prisma.partnerGroup.count({ where: { id: d.partnerGroupId } })))
    return NextResponse.json({ error: 'Partner group not found' }, { status: 404 });
  const invite = await prisma.partnerInvite.create({
    data: {
      brandId: brandNow(),
      code: newInviteCode(),
      masterId: master?.id ?? null,
      label: d.label || null,
      autoApprove: d.autoApprove,
      partnerGroupId: d.partnerGroupId ?? null,
      maxUses: d.maxUses ?? null,
      expiresAt: d.expiresAt ?? null,
      createdById: staff?.userId ?? null,
    },
    include,
  });
  await logAuditAction({
    request,
    action: 'partner_invite.created',
    objectType: 'PARTNER_INVITE',
    objectId: invite.id,
    payload: {
      master: master?.id ?? null,
      autoApprove: invite.autoApprove,
      partnerGroupId: invite.partnerGroupId,
      maxUses: invite.maxUses,
      expiresAt: invite.expiresAt,
    },
  });
  return NextResponse.json({ invite: presentInvite(invite, appUrl()) }, { status: 201 });
}
