/**
 * Partner news (SPEC COMM-2) for the screens: writing it, who gets it, sending it and how it went.
 * The worker does the sending (@fb/mail broadcasts.ts).
 *
 * Staff who see only some partners send only to those, and see only the news they wrote or sent.
 */
import type { Prisma } from '@fb/db';
import {
  audience,
  broadcastEmailData,
  cancelBroadcast,
  fillPlaceholders,
  renderTemplate,
  templateVars,
} from '@fb/mail';
import {
  type BroadcastContent,
  broadcastLinkProblem,
  describeSegment,
  EVERY_ACTIVE_PARTNER,
  parseBroadcastContent,
  parseSegment,
  SEGMENT_STATUSES,
  type Segment,
  textFor,
} from '@fb/shared/broadcasts';
import { EMAIL_LANGUAGE_KEYS, EMAIL_LANGUAGES } from '@fb/shared/notifications';
import { notificationPrefs, PARTNER_STATUS_LABELS } from '@fb/shared/partners';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { scopedTo, visibleAffiliateIds } from './access';
import { USER_ID_HEADER } from './permissions';
import { prisma } from './prisma';

export const broadcastInput = z
  .object({
    name: z.string().trim().min(1, 'Give it a name').max(120),
    segment: z.unknown(),
    content: z.unknown(),
    actionUrl: z
      .string()
      .trim()
      .transform((v) => v || null)
      .nullable()
      .default(null),
  })
  .strict();

/** Checks a draft's parts; unfinished texts are fine until it is sent. */
export function checkBroadcast(input: z.infer<typeof broadcastInput>, draft = true) {
  const segment = parseSegment(input.segment);
  if ('error' in segment) return segment;
  const link = input.actionUrl ? broadcastLinkProblem(input.actionUrl) : null;
  if (link) return { error: link };
  const content = parseBroadcastContent(input.content, input.actionUrl, draft);
  if ('error' in content) return content;
  return {
    data: {
      name: input.name,
      segment: segment.segment as unknown as Prisma.InputJsonObject,
      content: content.content as unknown as Prisma.InputJsonObject,
      actionUrl: input.actionUrl,
    },
  };
}

/** The news a staff member may open: all of it, or their own when they see only some partners. */
export async function mineOnly(request: Request): Promise<Prisma.BroadcastWhereInput> {
  const userId = request.headers.get(USER_ID_HEADER) ?? '';
  return (await visibleAffiliateIds(request)) === null
    ? {}
    : { OR: [{ createdById: userId }, { sentById: userId }] };
}

/** What can be chosen for a segment, within what this person sees. */
export async function segmentOptions(request: Request) {
  const where = scopedTo(await visibleAffiliateIds(request), 'id');
  const [groups, tags, countries, managers] = await Promise.all([
    prisma.partnerGroup.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.affiliate.findMany({ where: { ...where, tags: { isEmpty: false } }, select: { tags: true } }),
    prisma.affiliate.groupBy({ by: ['country'], where: { ...where, country: { not: null } } }),
    prisma.user.findMany({
      where: { role: 'ADMIN', managedAffiliates: { some: where } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
  ]);
  return {
    statuses: SEGMENT_STATUSES.map((key) => ({ key, label: PARTNER_STATUS_LABELS[key] })),
    groups,
    tags: [...new Set(tags.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b)),
    countries: countries.flatMap((c) => c.country ?? []).sort(),
    managers,
    languages: EMAIL_LANGUAGE_KEYS.map((code) => ({ code, label: EMAIL_LANGUAGES[code] })),
  };
}

async function segmentText(s: Segment): Promise<string> {
  const [groups, managers] = await Promise.all([
    s.groupIds.length
      ? prisma.partnerGroup.findMany({ where: { id: { in: s.groupIds } }, select: { id: true, name: true } })
      : [],
    s.managerIds.length
      ? prisma.user.findMany({ where: { id: { in: s.managerIds } }, select: { id: true, name: true } })
      : [],
  ]);
  const names = (list: { id: string; name: string }[]) => Object.fromEntries(list.map((x) => [x.id, x.name]));
  return describeSegment(s, { groups: names(groups), managers: names(managers) });
}

/** Who a segment is right now: how many, how many of them get no email, and their languages. */
export async function countAudience(segment: Segment, staffId: string) {
  const ids = await audience(prisma, segment, { brandId: brandNow(), staffId });
  const people = await prisma.affiliate.findMany({
    where: { id: { in: ids } },
    orderBy: { createdAt: 'asc' },
    select: { notificationPrefs: true, user: { select: { name: true, locale: true } } },
  });
  const languages: Record<string, number> = {};
  for (const p of people) languages[p.user.locale] = (languages[p.user.locale] ?? 0) + 1;
  return {
    count: people.length,
    noEmail: people.filter((p) => !notificationPrefs(p.notificationPrefs).program_news).length,
    languages,
    examples: people.slice(0, 5).map((p) => p.user.name),
    text: await segmentText(segment),
  };
}

const STATE = {
  id: true,
  name: true,
  status: true,
  segment: true,
  content: true,
  actionUrl: true,
  scheduledAt: true,
  startedAt: true,
  finishedAt: true,
  error: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { name: true } },
  sentBy: { select: { name: true } },
} as const;

/** Per broadcast: recipients, and their emails by state. */
async function results(ids: string[]) {
  const rows = ids.length
    ? await prisma.$queryRaw<
        { id: string; total: bigint; sent: bigint; waiting: bigint; failed: bigint; off: bigint }[]
      >`
    SELECT r.broadcast_id AS id, COUNT(*) AS total,
      COUNT(*) FILTER (WHERE e.status = 'SENT') AS sent,
      COUNT(*) FILTER (WHERE r.queued_at IS NULL OR e.status = 'QUEUED') AS waiting,
      COUNT(*) FILTER (WHERE e.status = 'FAILED') AS failed,
      COUNT(*) FILTER (WHERE e.status = 'SKIPPED' AND e.error = 'Turned off by the partner') AS off
    FROM broadcast_recipients r LEFT JOIN email_messages e ON e.id = r.email_id
    WHERE r.broadcast_id = ANY(${ids}::text[]) GROUP BY r.broadcast_id`
    : [];
  return new Map(
    rows.map((r) => [
      r.id,
      {
        recipients: Number(r.total),
        sent: Number(r.sent),
        waiting: Number(r.waiting),
        failed: Number(r.failed),
        turnedOff: Number(r.off),
      },
    ]),
  );
}

type Row = Prisma.BroadcastGetPayload<{ select: typeof STATE }>;
function view(b: Row, r: Awaited<ReturnType<typeof results>>) {
  const content = b.content as unknown as BroadcastContent;
  return {
    id: b.id,
    name: b.name,
    status: b.status,
    subject: content.en?.subject ?? '',
    languages: Object.keys(content),
    scheduledAt: b.scheduledAt,
    startedAt: b.startedAt,
    finishedAt: b.finishedAt,
    error: b.error,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
    createdBy: b.createdBy?.name ?? null,
    sentBy: b.sentBy?.name ?? null,
    results: r.get(b.id) ?? null,
  };
}

export async function listBroadcasts(request: Request) {
  const rows = await prisma.broadcast.findMany({
    where: await mineOnly(request),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 200,
    select: STATE,
  });
  const r = await results(rows.map((b) => b.id));
  return rows.map((b) => view(b, r));
}

export async function getBroadcast(request: Request, id: string) {
  const b = await prisma.broadcast.findFirst({ where: { id, ...(await mineOnly(request)) }, select: STATE });
  if (!b) return null;
  const parsed = parseSegment(b.segment);
  const segment = 'segment' in parsed ? parsed.segment : EVERY_ACTIVE_PARTNER;
  // Only partners this person may see are named
  const problems = await prisma.broadcastRecipient.findMany({
    where: {
      broadcastId: id,
      email: { status: 'FAILED' },
      ...scopedTo(await visibleAffiliateIds(request)),
    },
    take: 50,
    select: {
      affiliateId: true,
      affiliate: { select: { user: { select: { name: true } } } },
      email: { select: { error: true } },
    },
  });
  return {
    ...view(b, await results([id])),
    segment,
    segmentText: await segmentText(segment),
    content: b.content as unknown as BroadcastContent,
    actionUrl: b.actionUrl,
    problems: problems.map((p) => ({
      partner: { id: p.affiliateId, name: p.affiliate.user.name },
      error: p.email?.error ?? null,
    })),
  };
}

/** The email as a partner would get it in a language. */
export function previewBroadcast(content: BroadcastContent, actionUrl: string | null, locale: string) {
  const { data } = broadcastEmailData(
    { id: 'preview', content, actionUrl },
    { name: 'Alex Morgan', referralCode: 'ALEX2026', locale },
  );
  return renderTemplate('program_news', data, { locale });
}

/** Takes a scheduled one back to a draft; stops one that is being sent. */
export async function stopBroadcast(id: string) {
  const back = await prisma.broadcast.updateMany({
    where: { id, status: 'SCHEDULED' },
    data: { status: 'DRAFT', scheduledAt: null },
  });
  if (back.count) return { status: 'DRAFT' as const, stopped: 0 };
  const stopped = await cancelBroadcast(prisma, id);
  return stopped === null ? null : { status: 'CANCELLED' as const, stopped };
}

// ─── For partners ────────────────────────────────────────────────────

const NEWS_PAGE = 20;

/**
 * The news a partner was sent, newest first, in their language, also when they turned the emails
 * off. Of one that was stopped, only those who got the email still see it.
 */
export async function partnerNews(affiliateId: string, userId: string, page: number) {
  const [me, partner] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { locale: true, name: true } }),
    prisma.affiliate.findUniqueOrThrow({ where: { id: affiliateId }, select: { referralCode: true } }),
  ]);
  const where: Prisma.BroadcastRecipientWhereInput = {
    affiliateId,
    queuedAt: { not: null },
    OR: [{ broadcast: { status: { not: 'CANCELLED' } } }, { email: { status: 'SENT' } }],
  };
  const [total, rows] = await Promise.all([
    prisma.broadcastRecipient.count({ where }),
    prisma.broadcastRecipient.findMany({
      where,
      orderBy: [{ queuedAt: 'desc' }, { broadcastId: 'desc' }],
      skip: (page - 1) * NEWS_PAGE,
      take: NEWS_PAGE,
      select: { queuedAt: true, broadcast: { select: { id: true, content: true, actionUrl: true } } },
    }),
  ]);
  const vars = templateVars({ name: me.name, referralCode: partner.referralCode });
  const fill = (s: string) => fillPlaceholders(s, vars);
  return {
    news: rows.map(({ queuedAt, broadcast: b }) => {
      const { text } = textFor(b.content as unknown as BroadcastContent, me.locale);
      return {
        id: b.id,
        at: queuedAt,
        title: fill(text.subject),
        paragraphs: text.body
          .split(/\n\s*\n/)
          .map((p) => fill(p.trim()))
          .filter(Boolean),
        action: b.actionUrl && text.actionLabel ? { label: fill(text.actionLabel), url: b.actionUrl } : null,
      };
    }),
    total,
    page,
    pageSize: NEWS_PAGE,
  };
}

// ─── Unsubscribing from an email ─────────────────────────────────────

/** Whose link it is: where their news goes and whether it is on. The link can do nothing else. */
export async function unsubscribeState(token: string) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  const r = await prisma.broadcastRecipient.findUnique({
    where: { token },
    select: {
      affiliateId: true,
      affiliate: { select: { notificationPrefs: true, user: { select: { email: true } } } },
    },
  });
  if (!r) return null;
  const [name = '', domain = ''] = r.affiliate.user.email.split('@');
  return {
    affiliateId: r.affiliateId,
    on: notificationPrefs(r.affiliate.notificationPrefs).program_news,
    email: `${name.slice(0, 2)}…@${domain}`,
  };
}

export async function setProgramNews(token: string, on: boolean): Promise<boolean> {
  const s = await unsubscribeState(token);
  if (!s) return false;
  await prisma.$transaction(async (tx) => {
    const [a] = await tx.$queryRaw<{ prefs: unknown }[]>`
      SELECT notification_prefs AS prefs FROM affiliates WHERE id = ${s.affiliateId} FOR NO KEY UPDATE`;
    await tx.affiliate.update({
      where: { id: s.affiliateId },
      data: { notificationPrefs: { ...notificationPrefs(a?.prefs), program_news: on } },
    });
    // Also the one still waiting to be sent
    if (!on)
      await tx.emailMessage.updateMany({
        where: { affiliateId: s.affiliateId, kind: 'program_news', status: 'QUEUED' },
        data: { status: 'SKIPPED', error: 'Turned off by the partner', nextAttemptAt: null },
      });
  });
  return true;
}
