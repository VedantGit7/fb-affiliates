import { memberPermissions, ownerPermissions } from '@fb/shared/permissions';
import { reportTimeZone } from '@fb/stats';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { staffRoleLabel } from '@/lib/access';
import { readTheme } from '@/lib/brand-admin';
import { workInBrand } from '@/lib/current-brand';
import {
  callerPermissions,
  IMPERSONATION_MODE_HEADER,
  IMPERSONATOR_HEADER,
  USER_ID_HEADER,
} from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('me');

export async function GET(request: NextRequest) {
  // The brand of the address or the person's choice (ROL-4)
  const brandId = workInBrand(request);
  try {
    const userId = request.headers.get(USER_ID_HEADER)!;

    // Get user from database to ensure they still exist and get latest data
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        brandId: true,
        staffRole: true,
        locale: true,
        profilePicture: true,
        twoFactorEnabled: true,
        // The partner account in this brand (ROL-4), and how many brands they are in
        affiliates: { select: { id: true, brandId: true, status: true } },
        membership: {
          select: {
            permissions: true,
            allCampaigns: true,
            affiliate: {
              select: { brandId: true, status: true, companyName: true, user: { select: { name: true } } },
            },
          },
        },
        _count: { select: { passkeys: true } },
        // An advertiser login (NET-1): whose
        advertiserLogin: { select: { advertiser: { select: { id: true, name: true } } } },
      },
    });

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 401 });
    }

    const staffRole = user.role === 'ADMIN' && user.staffRole ? user.staffRole : null;
    const own = user.affiliates.find((a) => a.brandId === brandId) ?? null;
    const member = own || user.membership?.affiliate.brandId !== brandId ? null : user.membership;
    const [here, first] = await Promise.all([
      prisma.brand.findUnique({ where: { id: brandId }, select: { id: true, name: true, theme: true } }),
      prisma.brand.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } }),
    ]);
    // The first brand keeps the installation's own look; others show their name, colour and logo
    const brand = here && {
      id: here.id,
      name: here.name,
      theme: readTheme(here.theme),
      first: here.id === first?.id,
    };
    const portal =
      own?.status === 'ACTIVE'
        ? ownerPermissions()
        : member?.affiliate.status === 'ACTIVE'
          ? memberPermissions(member.permissions, member.allCampaigns)
          : new Set<string>();

    // Staff signed in as this partner (ADM-6): who, and whether they may change anything
    const impersonatorId = request.headers.get(IMPERSONATOR_HEADER);
    const impersonator = impersonatorId
      ? await prisma.user.findUnique({ where: { id: impersonatorId }, select: { name: true } })
      : null;

    return NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        // The zone reports count days in (SET-1), for pages that choose "today" themselves
        timeZone: await reportTimeZone(prisma, brandId),
        locale: user.locale,
        hasAffiliate: own?.status === 'ACTIVE' || member?.affiliate.status === 'ACTIVE',
        // Brands (ROL-4): the one being looked at, the person's account in it (null: not joined),
        // and whether they have a partner account in any brand
        brand,
        brandStatus: own?.status ?? member?.affiliate.status ?? null,
        isPartner: user.affiliates.length > 0 || !!user.membership,
        profilePicture: user.profilePicture,
        twoFactorEnabled: user.twoFactorEnabled,
        passkeys: user._count.passkeys,
        // Staff only: the role and what it allows (the UI hides what you cannot use;
        // every API still checks on the server)
        staffRole,
        staffRoleLabel: staffRole ? await staffRoleLabel(staffRole) : undefined,
        permissions: staffRole ? [...callerPermissions(request)] : [],
        // Partner portal: what this person may do, and whose account it is when a team member
        portalPermissions: [...portal],
        teamMemberOf: member ? (member.affiliate.companyName ?? member.affiliate.user.name) : null,
        advertiser: user.role === 'ADVERTISER' ? (user.advertiserLogin?.advertiser ?? null) : null,
        impersonation: impersonatorId
          ? {
              staffName: impersonator?.name ?? 'Staff',
              readOnly: request.headers.get(IMPERSONATION_MODE_HEADER) === 'read',
            }
          : null,
      },
    });
  } catch (error) {
    log.error('Auth check error', error);
    return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 });
  }
}
