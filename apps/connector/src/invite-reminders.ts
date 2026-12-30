/**
 * The reminder to an invited partner (step 6.67): a partner staff added who has not chosen a
 * password yet gets one email shortly before the link in their invitation stops working, with that
 * same link. The brand's `inviteReminderHours` says how long before (0: no reminders); a link
 * shorter than that is reminded halfway through instead. Links that already stopped working, and
 * password-reset links (an hour), get none. Sent at once like the invitation, so the link is not
 * stored; the log row is claimed first, so it goes once per link even with several workers.
 */
import type { PrismaClient } from '@fb/db';
import { appUrl, type Sender, sendEmailOnce } from '@fb/mail';
import { PARTNER_INVITE_REDIRECT } from '@fb/shared/partners';

const HOUR = 3_600_000;
/** Better Auth's own reset links work an hour; an invitation is longer */
const RESET_LINK_MS = HOUR + 5 * 60_000;
const PREFIX = 'reset-password:';

/** When the reminder for a link is due, or null when it gets none */
export function reminderDue(link: { createdAt: Date; expiresAt: Date }, reminderHours: number): Date | null {
  if (reminderHours <= 0) return null;
  const life = link.expiresAt.getTime() - link.createdAt.getTime();
  if (life <= RESET_LINK_MS) return null;
  return new Date(
    Math.max(link.expiresAt.getTime() - reminderHours * HOUR, link.createdAt.getTime() + life / 2),
  );
}

/** The invitation's link, as Better Auth made it (lib/auth's sendResetPassword) */
export function inviteUrl(token: string, base = appUrl()): string {
  return `${base}/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent(PARTNER_INVITE_REDIRECT)}`;
}

/** Sends the reminders that are due; returns how many went */
export async function remindInvitedPartners(
  prisma: PrismaClient,
  at: Date,
  opts: { send?: Sender /** Only these brands (tests share the database) */; brandIds?: string[] } = {},
): Promise<number> {
  const brands = new Map(
    (
      await prisma.brand.findMany({
        where: { inviteReminderHours: { gt: 0 }, ...(opts.brandIds && { id: { in: opts.brandIds } }) },
        select: { id: true, inviteReminderHours: true },
      })
    ).map((b) => [b.id, b.inviteReminderHours]),
  );
  if (!brands.size) return 0;
  const links = await prisma.verification.findMany({
    where: { identifier: { startsWith: PREFIX }, expiresAt: { gt: at } },
    select: { id: true, identifier: true, value: true, createdAt: true, expiresAt: true },
    orderBy: { expiresAt: 'asc' },
    take: 500,
  });
  // A quick look first: only links that may be due are checked against the partner
  const longest = Math.max(...brands.values());
  let sent = 0;
  for (const link of links) {
    const early = reminderDue(link, longest);
    if (!early || early > at) continue;
    const user = await prisma.user.findUnique({
      where: { id: link.value },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        affiliates: { select: { id: true, brandId: true }, take: 1 },
        accounts: { where: { providerId: 'credential', password: { not: null } }, select: { id: true } },
      },
    });
    const partner = user?.affiliates[0];
    if (!user || !partner || user.status !== 'ACTIVE' || user.accounts.length) continue;
    const hours = brands.get(partner.brandId);
    const due = hours ? reminderDue(link, hours) : null;
    if (!due || due > at) continue;
    const r = await sendEmailOnce(
      prisma,
      {
        kind: 'partner_invite_reminder',
        to: user.email,
        userId: user.id,
        affiliateId: partner.id,
        brandId: partner.brandId,
        data: {
          name: user.name,
          url: inviteUrl(link.identifier.slice(PREFIX.length)),
          hours: Math.max(1, Math.round((link.expiresAt.getTime() - at.getTime()) / HOUR)),
        },
      },
      `partner_invite_reminder:${link.id}`,
      { send: opts.send },
    );
    if (r?.ok) sent++;
  }
  return sent;
}
