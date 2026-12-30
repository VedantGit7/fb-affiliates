/**
 * Partner program settings that belong with partner management: auto-approve new sign-ups
 * (SPEC ADM-2), invite-only joining (BEY-6), whether a partner may approve or decline the
 * sub-affiliates who apply under them, and where a partner joining through a sub link goes in
 * the binary tree (BEY-12: OFF, LEFT, RIGHT or WEAKER leg of their master), how long the link in
 * an invitation works (1–168 hours, partners and staff), how many hours before it stops working
 * an invited partner gets a reminder (0: none) and the country code phone fields start with. Seeing
 * them needs affiliates.view; changing them, settings.manage.
 */

import { isCountry } from '@fb/shared/countries';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { INVITE_HOURS } from '@/lib/invite-link';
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
      inviteLinkHours: true,
      inviteReminderHours: true,
      defaultPhoneCountry: true,
    },
  });
  return NextResponse.json(present(brand));
}

const present = (b: {
  autoApproveAffiliates: boolean;
  inviteOnly: boolean;
  subApprovalByMaster: boolean;
  binaryPlacement: string;
  inviteLinkHours: number;
  inviteReminderHours: number;
  defaultPhoneCountry: string;
}) => ({
  autoApprove: b.autoApproveAffiliates,
  inviteOnly: b.inviteOnly,
  masterApproves: b.subApprovalByMaster,
  binaryPlacement: b.binaryPlacement,
  inviteHours: b.inviteLinkHours,
  reminderHours: b.inviteReminderHours,
  phoneCountry: b.defaultPhoneCountry,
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
      inviteHours: z.number().int().min(INVITE_HOURS.min).max(INVITE_HOURS.max).optional(),
      reminderHours: z.number().int().min(0).max(INVITE_HOURS.max).optional(),
      phoneCountry: z
        .string()
        .transform((c) => c.toUpperCase())
        .refine(isCountry)
        .optional(),
    })
    .strict()
    .refine((b) => Object.values(b).some((v) => v !== undefined))
    .safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json(
      {
        error:
          'Send { autoApprove: true | false }, { inviteOnly: true | false }, { masterApproves: true | false }, { binaryPlacement: OFF | LEFT | RIGHT | WEAKER }, { inviteHours: 1–168 }, { reminderHours: 0–168 } and/or { phoneCountry: a country code }',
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
      ...(parsed.data.inviteHours !== undefined && { inviteLinkHours: parsed.data.inviteHours }),
      ...(parsed.data.reminderHours !== undefined && { inviteReminderHours: parsed.data.reminderHours }),
      ...(parsed.data.phoneCountry !== undefined && { defaultPhoneCountry: parsed.data.phoneCountry }),
    },
    select: {
      autoApproveAffiliates: true,
      inviteOnly: true,
      subApprovalByMaster: true,
      binaryPlacement: true,
      inviteLinkHours: true,
      inviteReminderHours: true,
      defaultPhoneCountry: true,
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
            : parsed.data.binaryPlacement !== undefined
              ? 'PARTNER_BINARY_PLACEMENT_CHANGED'
              : 'PARTNER_INVITE_SETTINGS_CHANGED',
    objectType: 'BRAND',
    objectId: brandHere(),
    payload: parsed.data,
  });
  return NextResponse.json(present(brand));
}
