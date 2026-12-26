/**
 * What partners and staff hear about a competition (GAM-2): the email and the notification made
 * with it, or staff's notification that a ranking waits for them. Given to @fb/engine's
 * competition functions, which call it in the change's transaction.
 */
import type { Prisma } from '@fb/db';
import { fillTitle, localText, type Prize } from '@fb/shared/competitions';
import { notifyStaff } from './notices';
import { offeredLanguage, queueEmail } from './outbox';

/** The same as @fb/engine's CompetitionNotice (the engine does not depend on this package). */
export interface CompetitionMessage {
  kind: 'OPEN' | 'CHANGED' | 'DISQUALIFIED' | 'PRIZE' | 'CANCELLED' | 'REVIEW';
  competitionId: string;
  affiliateId: string | null;
  key: string;
  at: Date;
}

const KINDS = {
  OPEN: 'competition_open',
  CHANGED: 'competition_changed',
  DISQUALIFIED: 'competition_disqualified',
  PRIZE: 'competition_prize',
  CANCELLED: 'competition_cancelled',
} as const;

export async function queueCompetitionNotice(
  tx: Prisma.TransactionClient,
  m: CompetitionMessage,
): Promise<void> {
  const c = await tx.competition.findUnique({
    where: { id: m.competitionId },
    include: {
      brand: { select: { baseCurrency: true } },
      changes: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  if (!c) return;
  if (m.kind === 'REVIEW') {
    await notifyStaff(tx, {
      category: 'competition_prizes',
      kind: 'competition_review',
      title: `${fillTitle(c.name, c, 'en')} is over: approve the prizes`,
      body: 'The final ranking is ready. Nothing is paid until someone approves it.',
      url: `/admin/competitions/${c.id}`,
      permission: 'plans.approve',
      affiliateId: null,
      dedupeKey: `competition:${m.key}`,
      now: m.at,
    });
    return;
  }
  if (!m.affiliateId) return;
  const affiliate = await tx.affiliate.findUnique({
    where: { id: m.affiliateId },
    select: {
      brandId: true,
      userId: true,
      status: true,
      user: { select: { email: true, locale: true } },
      competitionEntries: { where: { competitionId: c.id } },
    },
  });
  if (affiliate?.status !== 'ACTIVE') return;
  const locale = await offeredLanguage(tx, affiliate.user.locale, affiliate.brandId);
  const text = (t: string | null, translations: unknown) => localText(t, translations, locale);
  const title = (t: string | null, translations: unknown) => fillTitle(text(t, translations), c, locale);
  const date = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString(locale === 'en' ? 'en-GB' : locale, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const money = (cents: number) =>
    new Intl.NumberFormat(locale === 'en' ? 'en-US' : locale, {
      style: 'currency',
      currency: c.brand.baseCurrency,
    }).format(cents / 100);
  const prizes = ((c.rules as { prizes?: Prize[] }).prizes ?? []) as Prize[];
  const entry = affiliate.competitionEntries[0];
  const data: Record<string, unknown> = {
    competitionId: c.id,
    competition: title(c.name, c.names),
  };
  if (m.kind === 'OPEN') {
    const first = prizes.find((p) => p.from === 1);
    Object.assign(data, {
      description: title(c.description, c.descriptions) || null,
      starts: date(c.startDay),
      ends: date(c.endDay),
      join: c.join,
      firstPrize: first
        ? [first.cents && money(first.cents), text(first.text, first.texts)].filter(Boolean).join(' + ')
        : null,
    });
  }
  if (m.kind === 'CHANGED') data.reason = text(c.changes[0]?.reason ?? '', c.changes[0]?.reasons);
  if (m.kind === 'CANCELLED') data.reason = text(c.cancelReason, c.cancelReasons);
  if (m.kind === 'DISQUALIFIED') data.reason = text(entry?.reason ?? '', entry?.reasons);
  if (m.kind === 'PRIZE') {
    const prize = prizes.find((p) => p.id === entry?.prizeId);
    Object.assign(data, {
      place: entry?.place,
      prizeCents: entry?.prizeCents || null,
      prize: prize ? text(prize.text, prize.texts) || null : null,
      currency: c.brand.baseCurrency,
    });
  }
  await queueEmail(tx, {
    kind: KINDS[m.kind],
    to: affiliate.user.email,
    userId: affiliate.userId,
    affiliateId: m.affiliateId,
    data,
    dedupeKey: `competition:${m.key}:${m.affiliateId}`,
    now: m.at,
  });
}
