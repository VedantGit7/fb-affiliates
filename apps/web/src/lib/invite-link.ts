/**
 * How long the link in an invitation works (staff added the partner or sent it again, or invited a
 * new staff member): the brand's `inviteLinkHours`, 1 to 168 hours, set on the Partners page. A
 * password-reset link keeps Better Auth's hour. The link is made by Better Auth's password reset;
 * its expiry is moved out right after, before the email goes (lib/auth sendResetPassword).
 */
import { brandNow } from '@/lib/brand-context';
import { prisma } from '@/lib/prisma';

export const INVITE_HOURS = { min: 1, max: 168, default: 72 } as const;

/** The current brand's invitation link lifetime, in hours */
export async function inviteLinkHours(): Promise<number> {
  const b = await prisma.brand.findUnique({ where: { id: brandNow() }, select: { inviteLinkHours: true } });
  return b?.inviteLinkHours ?? INVITE_HOURS.default;
}

/** Makes the reset link with this token work for `hours` from now */
export async function stretchInviteLink(token: string, hours: number): Promise<void> {
  await prisma.verification.updateMany({
    where: { identifier: `reset-password:${token}` },
    data: { expiresAt: new Date(Date.now() + hours * 3_600_000) },
  });
}
