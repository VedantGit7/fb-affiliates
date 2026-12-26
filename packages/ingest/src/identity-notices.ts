/**
 * Telling the partner and staff how an identity check ended (ONB-5): the partner by email (with
 * its in-app notification), staff in the app when a check is refused for good or the checked
 * country is not the one the partner gave. Used by the web app (webhooks, staff refresh) and the
 * worker.
 */

import type { PrismaClient } from '@fb/db';
import type { IdentityRefresh } from '@fb/engine';
import { notifyStaff, queueEmail } from '@fb/mail';
import { countryName } from '@fb/shared/countries';
import { logger } from '@fb/telemetry/log';

const log = logger('notify');

const KIND = {
  APPROVED: 'identity_verified',
  RETRY: 'identity_retry',
  REJECTED: 'identity_rejected',
} as const;

/** Queues what is due for a refresh; returns the partner email's id, if one was queued. */
export async function queueIdentityNotices(prisma: PrismaClient, r: IdentityRefresh): Promise<string | null> {
  if (!r.changed) return null;
  const a = await prisma.affiliate.findUnique({
    where: { id: r.affiliateId },
    select: { userId: true, referralCode: true, user: { select: { email: true, name: true } } },
  });
  if (!a) return null;
  const staff = (what: 'refused' | 'country', title: string, body: string | null) =>
    notifyStaff(prisma, {
      permission: 'compliance.review',
      affiliateId: r.affiliateId,
      category: 'documents',
      kind: 'staff.identity',
      title,
      body,
      url: `/admin/partners/${encodeURIComponent(r.affiliateId)}?tab=compliance`,
      dedupeKey: `identity:${r.checkId}:${what}:${r.status}`,
    }).catch((e) => log.error('staff identity notice failed', e));
  const who = `${a.user.name} (${a.referralCode})`;
  if (r.status === 'REJECTED') await staff('refused', `Identity check refused: ${a.user.name}`, who);
  if (r.countryMismatch)
    await staff(
      'country',
      `Identity checked in another country: ${a.user.name}`,
      `${who}: gave ${countryName(r.countryMismatch.given)}, the ID is from ${countryName(r.countryMismatch.checked)}`,
    );
  const kind = KIND[r.status as keyof typeof KIND];
  if (!kind) return null;
  return queueEmail(prisma, {
    kind,
    to: a.user.email,
    userId: a.userId,
    affiliateId: r.affiliateId,
    data: { name: a.user.name, verifiedName: r.verifiedName, reason: r.partnerMessage },
  });
}
