/**
 * In-app notifications (SPEC COMM-3, PRT-16). One row per person; the bell in the back office
 * and the portal reads them. A notification is made only when the person shows that category in
 * the app; it is marked for push when they also chose push and have a device that takes it (the
 * worker sends pushes, see push.ts).
 *
 * - createNotification(db, …)  for one person (made with most system emails, see NOTICES)
 * - notifyStaff(db, …)         for every active staff member who holds a permission and can see
 *                              the partner it is about (their data scope, as in the back office),
 *                              and for the Slack and Discord channels that want it (alerts.ts)
 */
import { type Prisma, type PrismaClient, workingBrand } from '@fb/db';
import { type NotificationCategory, notificationSettings } from '@fb/shared/notifications';
import { resolveStaffPermissions, STAFF_ROLES, type StaffPermission } from '@fb/shared/permissions';

import { queueStaffAlert } from './alerts';

type Db = PrismaClient | Prisma.TransactionClient;

export interface NoticeInput {
  userId: string;
  category: NotificationCategory;
  kind: string;
  title: string;
  body?: string | null;
  url?: string | null;
  /** Makes the same notice twice a no-op */
  dedupeKey?: string | null;
  now?: Date;
  /** The brand it is about (ROL-4); by default the one being worked in */
  brandId?: string;
}

/** Makes one notification. Returns its ID, or null when not wanted or already made. */
export async function createNotification(db: Db, input: NoticeInput): Promise<string | null> {
  const user = await db.user.findUnique({
    where: { id: input.userId },
    select: {
      status: true,
      notificationSettings: true,
      telegramLink: { select: { userId: true } },
      _count: { select: { pushSubscriptions: true } },
    },
  });
  if (!user || user.status !== 'ACTIVE') return null;
  const prefs = notificationSettings(user.notificationSettings);
  if (!prefs.inApp[input.category]) return null;
  const row = {
    brandId: input.brandId ?? workingBrand(),
    userId: input.userId,
    category: input.category,
    kind: input.kind.slice(0, 60),
    title: input.title.slice(0, 200),
    body: input.body?.trim() ? input.body.trim().slice(0, 500) : null,
    url: safePath(input.url),
    pushPending: prefs.push[input.category] && user._count.pushSubscriptions > 0,
    telegramPending: prefs.telegram[input.category] && !!user.telegramLink,
    createdAt: input.now ?? new Date(),
  };
  if (!input.dedupeKey) return (await db.notification.create({ data: row, select: { id: true } })).id;
  const key = input.dedupeKey.slice(0, 200);
  const made = await db.notification.createMany({ data: [{ ...row, dedupeKey: key }], skipDuplicates: true });
  if (!made.count) return null;
  return (await db.notification.findUnique({ where: { dedupeKey: key }, select: { id: true } }))?.id ?? null;
}

/** Only paths of this app are opened from a notification. */
function safePath(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.startsWith('/') && !url.startsWith('//') ? url.slice(0, 500) : null;
}

/**
 * Active staff who hold a permission and may see the partner (null: about the whole programme).
 * Same rules as the back office's data scope (apps/web/src/lib/access.ts).
 */
export async function staffToNotify(
  db: Db,
  permission: StaffPermission,
  affiliateId: string | null,
): Promise<string[]> {
  const [staff, custom, partner] = await Promise.all([
    db.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE', staffRole: { not: null } },
      select: { id: true, staffRole: true, dataScope: true, scopeCountries: true, staffTeam: true },
    }),
    db.staffRole.findMany({
      select: {
        key: true,
        label: true,
        description: true,
        permissions: true,
        includes: true,
        excludes: true,
      },
    }),
    affiliateId
      ? db.affiliate.findUnique({
          where: { id: affiliateId },
          select: { managerId: true, country: true, manager: { select: { staffTeam: true } } },
        })
      : null,
  ]);
  const out: string[] = [];
  for (const s of staff) {
    const role = s.staffRole as string;
    const perms = resolveStaffPermissions(role, Object.hasOwn(STAFF_ROLES, role) ? [] : custom);
    if (!perms.has(permission)) continue;
    if (affiliateId) {
      if (!partner) continue;
      if (s.scopeCountries.length && !(partner.country && s.scopeCountries.includes(partner.country)))
        continue;
      if (s.dataScope === 'ASSIGNED' && partner.managerId !== s.id) continue;
      if (
        s.dataScope === 'TEAM' &&
        partner.managerId !== s.id &&
        !(s.staffTeam && partner.manager?.staffTeam === s.staffTeam)
      )
        continue;
    } else if (s.dataScope !== 'ALL' || s.scopeCountries.length) {
      // Programme-wide work is for staff who see every partner
      continue;
    }
    out.push(s.id);
  }
  return out;
}

/** One notification for each staff member who should hear about it. Returns how many were made. */
export async function notifyStaff(
  db: Db,
  input: Omit<NoticeInput, 'userId'> & { permission: StaffPermission; affiliateId: string | null },
): Promise<number> {
  const { permission, affiliateId, ...notice } = input;
  let n = 0;
  // About a partner: in the partner's brand (ROL-4)
  if (affiliateId && !notice.brandId)
    notice.brandId = (
      await db.affiliate.findUnique({ where: { id: affiliateId }, select: { brandId: true } })
    )?.brandId;
  await queueStaffAlert(db, notice, notice.brandId);
  for (const userId of await staffToNotify(db, permission, affiliateId)) {
    const id = await createNotification(db, {
      ...notice,
      userId,
      dedupeKey: notice.dedupeKey ? `${notice.dedupeKey}:${userId}` : null,
    });
    if (id) n++;
  }
  return n;
}
