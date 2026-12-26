/**
 * A partner's team members (PRT-13): people who sign in with their own email and work on the
 * owner's account with the permissions and campaigns the owner chose. Money, payout methods,
 * the account's settings and the team itself stay with the owner.
 */
import { AFFILIATE_PERMISSIONS, MEMBER_DEFAULT, MEMBER_GRANTABLE } from '@fb/shared/permissions';
import { z } from 'zod';
import { auth, TEAM_INVITE_REDIRECT } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { CREDENTIAL_PROVIDER } from '@/lib/users';

export const MAX_TEAM_MEMBERS = 20;

const grantable = z.enum(MEMBER_GRANTABLE as [string, ...string[]]);

export const memberAccess = z.object({
  permissions: z
    .array(grantable)
    .max(MEMBER_GRANTABLE.length)
    .default([...MEMBER_DEFAULT]),
  allCampaigns: z.boolean().default(true),
  campaignIds: z.array(z.string().min(1).max(40)).max(200).default([]),
});

export const memberInvite = memberAccess.extend({
  email: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase().trim()),
  name: z.string().trim().min(1).max(120),
});

export const memberUpdate = z
  .object({
    permissions: z.array(grantable).max(MEMBER_GRANTABLE.length).optional(),
    allCampaigns: z.boolean().optional(),
    campaignIds: z.array(z.string().min(1).max(40)).max(200).optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
    resendInvite: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to change' });

/** The permissions an owner may give, with their descriptions, for the team screen. */
export const GRANTABLE_LIST = MEMBER_GRANTABLE.map((key) => ({ key, label: AFFILIATE_PERMISSIONS[key] }));

/** Why these campaigns cannot be given, or null. They must be the account's own. */
export async function campaignProblem(affiliateId: string, allCampaigns: boolean, campaignIds: string[]) {
  if (allCampaigns) return null;
  if (campaignIds.length === 0) return 'Choose at least one campaign, or allow all campaigns';
  const own = await prisma.campaign.count({ where: { affiliateId, id: { in: campaignIds } } });
  return own === new Set(campaignIds).size ? null : 'One of the campaigns is not yours';
}

export async function sendTeamInvite(email: string) {
  await auth.api.requestPasswordReset({ body: { email, redirectTo: TEAM_INVITE_REDIRECT } });
}

export const memberSelect = {
  id: true,
  permissions: true,
  allCampaigns: true,
  campaignIds: true,
  createdAt: true,
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      status: true,
      lastLogin: true,
      accounts: { where: { providerId: CREDENTIAL_PROVIDER }, select: { id: true } },
    },
  },
} as const;

type MemberRow = {
  id: string;
  permissions: string[];
  allCampaigns: boolean;
  campaignIds: string[];
  createdAt: Date;
  user: {
    id: string;
    name: string;
    email: string;
    status: string;
    lastLogin: Date | null;
    accounts: { id: string }[];
  };
};

export function presentMember(m: MemberRow) {
  const { accounts, ...user } = m.user;
  return { ...m, user, invitePending: accounts.length === 0 };
}
