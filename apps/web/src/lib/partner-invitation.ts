/**
 * Partner invitations: staff add a partner (or import one) and the partner gets an email with a
 * link to choose their password. A partner who has not chosen one yet is "invited" (the
 * Partners page's Invited tab): people who sign up themselves always set a password. Sending
 * the invitation again ends the earlier links. How long a link works: lib/invite-link; the
 * Invited filter: NO_PASSWORD_YET in lib/partners.
 */
import { auth, PARTNER_INVITE_REDIRECT } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

/** Emails the invitation; links sent before stop working. Throws when the email cannot be sent. */
export async function sendPartnerInvitation(user: { id: string; email: string }): Promise<void> {
  await prisma.verification.deleteMany({
    where: { value: user.id, identifier: { startsWith: 'reset-password:' } },
  });
  await auth.api.requestPasswordReset({ body: { email: user.email, redirectTo: PARTNER_INVITE_REDIRECT } });
}

/** Whether a user has chosen a password */
export async function hasPassword(userId: string): Promise<boolean> {
  return (
    (await prisma.account.count({
      where: { userId, providerId: 'credential', password: { not: null } },
    })) > 0
  );
}

/** The latest link sent to each user: when, and until when it works */
export async function invitationLinks(userIds: string[]) {
  const out = new Map<string, { sentAt: Date; expiresAt: Date }>();
  if (!userIds.length) return out;
  const rows = await prisma.verification.findMany({
    where: { value: { in: userIds }, identifier: { startsWith: 'reset-password:' } },
    select: { value: true, createdAt: true, expiresAt: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const r of rows) out.set(r.value, { sentAt: r.createdAt, expiresAt: r.expiresAt });
  return out;
}
