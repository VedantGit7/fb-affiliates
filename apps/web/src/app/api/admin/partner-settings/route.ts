/**
 * Partner program settings that belong with partner management: auto-approve new sign-ups
 * (SPEC ADM-2), invite-only joining (BEY-6), whether a partner may approve or decline the
 * sub-affiliates who apply under them, and where a partner joining through a sub link goes in
 * the binary tree (BEY-12: OFF, LEFT, RIGHT or WEAKER leg of their master). Seeing them needs affiliates.view; changing
 * them, settings.manage.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

// The brand being worked in (ROL-4)
const brandHere = () => brandNow();

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandHere() },
    select: {
      autoApproveAffiliates: true,
      inviteOnly: true,
      subApprovalByMaster: true,
      binaryPlacement: true,
    },
  });
  return NextResponse.json(present(brand));
}

const present = (b: {
  autoApproveAffiliates: boolean;
  inviteOnly: boolean;
  subApprovalByMaster: boolean;
  binaryPlacement: string;
}) => ({
  autoApprove: b.autoApproveAffiliates,
  inviteOnly: b.inviteOnly,
  masterApproves: b.subApprovalByMaster,
  binaryPlacement: b.binaryPlacement,
});

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = z
    .object({
      autoApprove: z.boolean().optional(),
      inviteOnly: z.boolean().optional(),
      masterApproves: z.boolean().optional(),
      binaryPlacement: z.enum(['OFF', 'LEFT', 'RIGHT', 'WEAKER']).optional(),
    })
    .strict()
    .refine(
      (b) =>
        b.autoApprove !== undefined ||
        b.inviteOnly !== undefined ||
        b.masterApproves !== undefined ||
        b.binaryPlacement !== undefined,
    )
    .safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json(
      {
        error:
          'Send { autoApprove: true | false }, { inviteOnly: true | false }, { masterApproves: true | false } and/or { binaryPlacement: OFF | LEFT | RIGHT | WEAKER }',
      },
      { status: 400 },
    );
  const brand = await prisma.brand.update({
    where: { id: brandHere() },
    data: {
      ...(parsed.data.autoApprove !== undefined && { autoApproveAffiliates: parsed.data.autoApprove }),
      ...(parsed.data.inviteOnly !== undefined && { inviteOnly: parsed.data.inviteOnly }),
      ...(parsed.data.masterApproves !== undefined && { subApprovalByMaster: parsed.data.masterApproves }),
      ...(parsed.data.binaryPlacement !== undefined && { binaryPlacement: parsed.data.binaryPlacement }),
    },
    select: {
      autoApproveAffiliates: true,
      inviteOnly: true,
      subApprovalByMaster: true,
      binaryPlacement: true,
    },
  });
  await logAuditAction({
    request,
    actorId: request.headers.get('x-user-id')!,
    action:
      parsed.data.autoApprove !== undefined
        ? 'PARTNER_AUTO_APPROVE_CHANGED'
        : parsed.data.inviteOnly !== undefined
          ? 'PARTNER_INVITE_ONLY_CHANGED'
          : parsed.data.masterApproves !== undefined
            ? 'PARTNER_SUB_APPROVAL_CHANGED'
            : 'PARTNER_BINARY_PLACEMENT_CHANGED',
    objectType: 'BRAND',
    objectId: brandHere(),
    payload: parsed.data,
  });
  return NextResponse.json(present(brand));
}
