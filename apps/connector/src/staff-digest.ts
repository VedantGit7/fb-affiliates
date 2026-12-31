/**
 * The staff daily summary (6.69, closes 4.106): once a day, at the hour a staff member chose on
 * their Notifications page (in their brand's time zone), one email with what waits for them:
 * applications, documents, payments to approve and to send, held sales, plan changes, promo
 * codes partners asked for (6.70) and their own tasks due. Each line counts only what their role allows and their data scope covers, in
 * each brand they work in. Nothing is sent on a day when nothing waits. The day is claimed on the
 * person first, so several workers send it once.
 */
import { type Prisma, type PrismaClient, staffScopeWhere } from '@fb/db';
import { queueEmail } from '@fb/mail';
import { DIGEST_LINES, type DigestLineKey } from '@fb/shared/notifications';
import { resolveStaffPermissions, STAFF_ROLES } from '@fb/shared/permissions';

interface Ctx {
  prisma: PrismaClient;
  brandId: string;
  userId: string;
  /** Partners in their data scope; empty means every partner */
  partner: Prisma.AffiliateWhereInput;
  endOfDay: Date;
}

/** How each line of the summary (DIGEST_LINES) is counted */
const COUNTS: Record<DigestLineKey, (c: Ctx) => Promise<number>> = {
  applications: (c) =>
    c.prisma.affiliate.count({ where: { brandId: c.brandId, status: 'PENDING', ...c.partner } }),
  documents: (c) =>
    c.prisma.complianceDocument.count({
      where: { status: 'PENDING', affiliate: { brandId: c.brandId, ...c.partner } },
    }),
  to_approve: (c) =>
    c.prisma.payment.count({ where: { brandId: c.brandId, status: 'IN_APPROVAL', affiliate: c.partner } }),
  to_send: (c) =>
    c.prisma.payment.count({ where: { brandId: c.brandId, status: 'APPROVED', affiliate: c.partner } }),
  // A quality rule's waiting window is not for staff to decide yet
  held_sales: (c) =>
    c.prisma.fraudReview.count({
      where: {
        brandId: c.brandId,
        status: 'PENDING',
        heldFor: { not: 'quality_window' },
        affiliate: c.partner,
      },
    }),
  plan_changes: (c) =>
    c.prisma.planChangeRequest.count({
      where: { brandId: c.brandId, status: 'PENDING', NOT: { requestedById: c.userId } },
    }),
  coupon_requests: (c) =>
    c.prisma.couponRequest.count({
      where: { brandId: c.brandId, status: 'PENDING', affiliate: c.partner },
    }),
  tasks: (c) =>
    c.prisma.partnerTask.count({
      where: {
        assigneeId: c.userId,
        status: 'OPEN',
        dueAt: { lte: c.endOfDay },
        affiliate: { brandId: c.brandId },
      },
    }),
};

/** The date (YYYY-MM-DD), hour and minute at `at` in a time zone */
export function localDay(at: Date, timeZone: string): { date: string; hour: number; minute: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);
  } catch {
    return localDay(at, 'UTC');
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  };
}

/** Sends the summaries that are due; returns how many were queued */
export async function sendStaffDigests(
  prisma: PrismaClient,
  at: Date,
  opts: { /** Only these people (tests share the database) */ userIds?: string[] } = {},
): Promise<number> {
  const staff = await prisma.user.findMany({
    where: {
      role: 'ADMIN',
      status: 'ACTIVE',
      staffRole: { not: null },
      digestHour: { not: null },
      ...(opts.userIds && { id: { in: opts.userIds } }),
    },
    select: {
      id: true,
      email: true,
      name: true,
      brandId: true,
      staffRole: true,
      staffBrandIds: true,
      digestHour: true,
      digestSentAt: true,
    },
  });
  if (!staff.length) return 0;
  const [brands, custom] = await Promise.all([
    prisma.brand.findMany({
      select: { id: true, name: true, timeZone: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.staffRole.findMany({
      select: {
        key: true,
        label: true,
        description: true,
        permissions: true,
        includes: true,
        excludes: true,
      },
    }),
  ]);
  let queued = 0;
  for (const s of staff) {
    const home = brands.find((b) => b.id === s.brandId) ?? brands[0];
    const tz = home?.timeZone || 'UTC';
    const now = localDay(at, tz);
    if (now.hour < (s.digestHour ?? 0)) continue;
    if (s.digestSentAt && localDay(s.digestSentAt, tz).date === now.date) continue;
    // Claimed first: another worker that read the same row finds it taken
    const claimed = await prisma.user.updateMany({
      where: { id: s.id, digestSentAt: s.digestSentAt },
      data: { digestSentAt: at },
    });
    if (!claimed.count) continue;

    const role = s.staffRole as string;
    const perms = resolveStaffPermissions(role, Object.hasOwn(STAFF_ROLES, role) ? [] : custom);
    const partner = (await staffScopeWhere(prisma, s.id)) ?? {};
    // The end of their day, for tasks due today
    const endOfDay = new Date(at.getTime() + (24 * 60 - (now.hour * 60 + now.minute)) * 60_000);
    const mine = s.staffBrandIds.length ? brands.filter((b) => s.staffBrandIds.includes(b.id)) : brands;
    const sections: { brand: string | null; items: { key: string; label: string; count: number }[] }[] = [];
    for (const b of mine) {
      const items: { key: string; label: string; count: number }[] = [];
      for (const line of DIGEST_LINES) {
        if (!perms.has(line.permission)) continue;
        const count = await COUNTS[line.key]({ prisma, brandId: b.id, userId: s.id, partner, endOfDay });
        if (count > 0) items.push({ key: line.key, label: line.label, count });
      }
      if (items.length) sections.push({ brand: mine.length > 1 ? b.name : null, items });
    }
    if (!sections.length) continue;
    const id = await queueEmail(prisma, {
      kind: 'staff_digest',
      to: s.email,
      userId: s.id,
      brandId: home?.id,
      data: { name: s.name, date: now.date, sections },
      dedupeKey: `staff_digest:${s.id}:${now.date}`,
      now: at,
    });
    if (id) queued++;
  }
  return queued;
}
