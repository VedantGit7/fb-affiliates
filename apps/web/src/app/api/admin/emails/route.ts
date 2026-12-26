/**
 * System emails for staff (SPEC COMM-1): the catalogue of emails the system sends, with how many
 * went out in the last 30 days, and the email log (every email, including ones a partner turned
 * off and ones that failed). Staff change the wording per language in emails/templates/[kind].
 *
 * Refferq's editable templates were retired in step 1.10: POST, PUT and DELETE answer 410.
 */
import { TEMPLATES, template } from '@fb/mail';
import { type NextRequest, NextResponse } from 'next/server';
import { affiliateFilter, scopedTo, visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const LIMIT = 200;
const STATUSES = ['QUEUED', 'SENT', 'FAILED', 'SKIPPED'] as const;
type Status = (typeof STATUSES)[number];

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'emails.view');
  if (denied) return denied;
  const q = request.nextUrl.searchParams;
  const status = STATUSES.includes(q.get('status') as Status) ? (q.get('status') as Status) : undefined;
  const kind = q.get('kind') && template(q.get('kind') as string) ? (q.get('kind') as string) : undefined;
  const to = q.get('to')?.trim().slice(0, 200) || undefined;
  const affiliateId = q.get('affiliateId') || undefined;
  const since = new Date(Date.now() - 30 * 86_400_000);
  // Staff with a data scope see only email to their partners
  const ids = await visibleAffiliateIds(request);
  const partners = affiliateFilter(ids, affiliateId);

  const [messages, counts, last] = await Promise.all([
    prisma.emailMessage.findMany({
      where: {
        status,
        kind,
        ...partners,
        toEmail: to ? { contains: to, mode: 'insensitive' } : undefined,
      },
      orderBy: { createdAt: 'desc' },
      take: LIMIT,
      select: {
        id: true,
        kind: true,
        toEmail: true,
        subject: true,
        status: true,
        attempts: true,
        error: true,
        sentAt: true,
        nextAttemptAt: true,
        createdAt: true,
        transport: true,
        affiliate: { select: { id: true, user: { select: { name: true } } } },
      },
    }),
    prisma.emailMessage.groupBy({
      by: ['kind', 'status'],
      where: { createdAt: { gte: since }, ...scopedTo(ids) },
      _count: { _all: true },
    }),
    prisma.emailMessage.groupBy({
      by: ['kind'],
      where: { status: 'SENT', ...scopedTo(ids) },
      _max: { sentAt: true },
    }),
  ]);

  const count = (k: string, s: Status) =>
    counts.find((c) => c.kind === k && c.status === s)?._count._all ?? 0;
  const summary = Object.fromEntries(
    STATUSES.map((s) => [s, counts.filter((c) => c.status === s).reduce((n, c) => n + c._count._all, 0)]),
  ) as Record<Status, number>;

  return NextResponse.json({
    // Partner news has its own page: its wording is written for each message
    templates: TEMPLATES.filter((t) => !t.ownWording).map((t) => ({
      key: t.key,
      label: t.label,
      description: t.description,
      audience: t.audience,
      category: t.category,
      // Security emails carry codes or links: always sent, never kept
      canTurnOff: t.category !== 'security' && t.category !== 'account',
      sent30d: count(t.key, 'SENT'),
      failed30d: count(t.key, 'FAILED'),
      skipped30d: count(t.key, 'SKIPPED'),
      lastSent: last.find((l) => l.kind === t.key)?._max.sentAt ?? null,
    })),
    summary,
    messages: messages.map(({ affiliate, ...m }) => ({
      ...m,
      label: template(m.kind)?.label ?? m.kind,
      canResend: m.status === 'FAILED' && template(m.kind)?.category !== 'security',
      partner: affiliate ? { id: affiliate.id, name: affiliate.user.name } : null,
    })),
    limit: LIMIT,
  });
}

function retired(request: Request) {
  const denied = requirePermission(request, 'emails.manage');
  if (denied) return denied;
  return NextResponse.json(
    {
      error: 'This endpoint was retired',
      instead:
        'System email wording is part of the app. Preview each email under Admin → Emails; editing per language comes in a later release.',
    },
    { status: 410 },
  );
}

export const POST = retired;
export const PUT = retired;
export const DELETE = retired;
