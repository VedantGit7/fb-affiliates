/**
 * Competitions (SPEC GAM-2, PRT-15) for the admin and the portal: what staff enter, saved,
 * published, cancelled and shown, and what a partner sees.
 *
 * One form holds everything. Texts, the picture, what partners see of each other and the repetition
 * change at once. The deal itself (scoring, prizes, ties, the last day and the time zone) can change
 * until the end, but once partners have seen it every change needs a reason, is kept with what it
 * was before, and is shown to those taking part. Nothing about the ranking changes after approval.
 */
import type { Prisma } from '@fb/db';
import {
  CompetitionError,
  candidates,
  competitionBounds,
  competitionRulesSchema,
  competitionState,
  rankingKey,
  readCompetitionRules,
  refreshStandings,
  salesInReview,
} from '@fb/engine';
import { PORTAL_LANGUAGE_KEYS } from '@fb/i18n';
import { queueCompetitionNotice } from '@fb/mail';
import {
  type ChangePart,
  type CompetitionRules,
  type CompetitionTerms,
  changedParts,
  competitionKpis,
  exampleRules,
  nextRound,
  REPEATS,
  scoreLines,
} from '@fb/shared/competitions';
import { normaliseCountry } from '@fb/shared/countries';
import { usesCommissionKpis } from '@fb/shared/kpi';
import { isTimeZone, localDay } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { deleteCreativeFile } from '@/lib/creative-files';
import { activeFormulaKpis, kpiCatalogue } from '@/lib/kpi-dictionary';
import { approvalRequired } from '@/lib/plan-changes';
import { prisma } from '@/lib/prisma';
import { resolveAffiliates } from '@/lib/promotions-db';

export const notify = queueCompetitionNotice;

// ─── What staff enter ─────────────────────────────────────────────

/** The same text in other portal languages; empty ones are dropped and show the English text */
export const translations = (max: number) =>
  z
    .record(z.string(), z.string().trim().max(max))
    .default({})
    .transform((t) =>
      Object.fromEntries(
        Object.entries(t).filter(
          ([k, v]) => v && k !== 'en' && (PORTAL_LANGUAGE_KEYS as string[]).includes(k),
        ),
      ),
    );
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a day')
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'Pick a day that exists');
const codes = z.array(z.string().trim().min(1).max(64)).max(500).default([]);

export const competitionDocSchema = z
  .object({
    name: z.string().trim().min(2, 'Give the competition a name').max(80),
    names: translations(80),
    description: z.string().trim().max(1000).nullish(),
    descriptions: translations(1000),
    terms: z.string().trim().max(5000).nullish(),
    termsTexts: translations(5000),
    startDay: day,
    endDay: day,
    timeZone: z.string().max(64).refine(isTimeZone, 'Pick a time zone from the list'),
    join: z.enum(['AUTO', 'SELF', 'INVITE']),
    /** IDs or referral codes */
    affiliates: codes,
    excluded: codes,
    partnerGroupIds: z.array(z.string().min(1).max(64)).max(50).default([]),
    countries: z.array(z.string().trim().min(2).max(3)).max(250).default([]),
    showNames: z.boolean(),
    showPoints: z.boolean(),
    placesShown: z.number().int().min(0).max(500),
    notify: z.boolean(),
    repeat: z.enum(REPEATS),
    repeatPublish: z.boolean(),
    repeatAheadDays: z.number().int().min(0).max(90),
    repeatUntil: day.nullable().default(null),
    rules: competitionRulesSchema,
    /** A change of the deal after publishing: why, for those taking part */
    reason: z.string().trim().max(500).nullish(),
    reasons: translations(500),
  })
  .strict();
export type CompetitionDoc = z.infer<typeof competitionDocSchema>;

export function parseDoc(body: unknown): CompetitionDoc {
  const r = competitionDocSchema.safeParse(body);
  if (!r.success) throw new CompetitionError(400, r.error.issues[0]?.message ?? 'Invalid input');
  const d = r.data;
  if (d.endDay < d.startDay) throw new CompetitionError(400, 'The last day is before the first day');
  if (d.endDay > `${Number(d.startDay.slice(0, 4)) + 2}${d.startDay.slice(4)}`)
    throw new CompetitionError(400, 'A competition can last two years at most');
  return d;
}

/** What the database has to confirm: KPIs, partners, groups and countries. */
export async function checkDoc(d: CompetitionDoc, brandId: string) {
  const [catalogue, { rows }] = await Promise.all([
    kpiCatalogue(prisma, brandId),
    activeFormulaKpis(prisma, brandId),
  ]);
  for (const key of competitionKpis(d.rules)) {
    const k = catalogue.find((x) => x.key === key);
    if (!k) throw new CompetitionError(400, `There is no KPI “${key}”`);
    if (usesCommissionKpis(key, rows))
      throw new CompetitionError(
        400,
        `The score cannot depend on commission (“${k.label}”): prizes are commission too. Use sales, revenue or sign-ups.`,
      );
    if (!k.partner)
      throw new CompetitionError(
        400,
        `Partners cannot see “${k.label}”, so they could not check their score. Pick another result, or let partners see it under KPIs.`,
      );
  }
  const [only, not] = [await resolveAffiliates(d.affiliates), await resolveAffiliates(d.excluded)];
  if ('error' in only) throw new CompetitionError(400, only.error);
  if ('error' in not) throw new CompetitionError(400, not.error);
  const groups = [...new Set(d.partnerGroupIds)];
  if ((await prisma.partnerGroup.count({ where: { id: { in: groups }, brandId } })) < groups.length)
    throw new CompetitionError(400, 'A partner group in the list no longer exists');
  const countries = d.countries.map((c) => {
    const code = normaliseCountry(c);
    if (!code) throw new CompetitionError(400, `“${c}” is not a country code`);
    return code;
  });
  return {
    affiliateIds: only.ids,
    excludedAffiliateIds: not.ids,
    partnerGroupIds: groups,
    countries: [...new Set(countries)],
  };
}

// ─── Reading ──────────────────────────────────────────────────────

const person = { select: { id: true, name: true } } as const;
export const competitionInclude = {
  createdBy: person,
  requestedBy: person,
  approvedBy: person,
  changes: { orderBy: { createdAt: 'desc' }, include: { createdBy: person } },
} satisfies Prisma.CompetitionInclude;
export type CompetitionRow = Prisma.CompetitionGetPayload<{ include: typeof competitionInclude }>;

export async function findCompetition(id: string, brandId: string): Promise<CompetitionRow> {
  const c = await prisma.competition.findFirst({ where: { id, brandId }, include: competitionInclude });
  if (!c) throw new CompetitionError(404, 'Competition not found');
  return c;
}

const PAID = { notIn: ['REJECTED' as const, 'CANCELLED' as const] };
type Texts = Record<string, string>;
/** The picture's public address; a new picture has a new one, so browsers never show the old */
export const pictureUrl = (c: { id: string; imageKey: string | null }) =>
  c.imageKey ? `/cr/${c.id}?v=${c.imageKey.slice(-8)}` : null;

export async function presentCompetitions(rows: CompetitionRow[], now = new Date()) {
  const ids = rows.map((r) => r.id);
  const [counts, prizes, paid, people, latest] = await Promise.all([
    prisma.competitionEntry.groupBy({
      by: ['competitionId', 'status'],
      where: { competitionId: { in: ids } },
      _count: { _all: true },
    }),
    prisma.competitionEntry.groupBy({
      by: ['competitionId'],
      where: { competitionId: { in: ids }, place: { not: null } },
      _count: { _all: true },
      _sum: { prizeCents: true },
    }),
    prisma.commission.groupBy({
      by: ['competitionId'],
      where: { competitionId: { in: ids }, status: PAID },
      _sum: { amountCents: true },
    }),
    prisma.affiliate.findMany({
      where: { id: { in: rows.flatMap((r) => [...r.affiliateIds, ...r.excludedAffiliateIds]) } },
      select: { id: true, referralCode: true, user: { select: { name: true } } },
    }),
    prisma.competition.groupBy({
      by: ['seriesId'],
      where: { seriesId: { in: rows.map((r) => r.seriesId) } },
      _max: { number: true },
    }),
  ]);
  const who = (list: string[]) =>
    list.flatMap((id) => {
      const a = people.find((x) => x.id === id);
      return a ? [{ id, referralCode: a.referralCode, name: a.user.name }] : [];
    });
  return rows.map((c) => {
    const count = (status: string) =>
      counts.find((x) => x.competitionId === c.id && x.status === status)?._count._all ?? 0;
    const p = prizes.find((x) => x.competitionId === c.id);
    return {
      id: c.id,
      name: c.name,
      names: c.names as Texts,
      description: c.description,
      descriptions: c.descriptions as Texts,
      terms: c.terms,
      termsTexts: c.termsTexts as Texts,
      picture: pictureUrl(c),
      state: competitionState(c, now),
      startDay: c.startDay,
      endDay: c.endDay,
      timeZone: c.timeZone,
      startsAt: c.startsAt,
      endsAt: c.endsAt,
      join: c.join,
      affiliates: who(c.affiliateIds),
      excluded: who(c.excludedAffiliateIds),
      partnerGroupIds: c.partnerGroupIds,
      countries: c.countries,
      showNames: c.showNames,
      showPoints: c.showPoints,
      placesShown: c.placesShown,
      notify: c.notify,
      rules: readCompetitionRules(c.rules),
      repeat: c.repeat,
      repeatPublish: c.repeatPublish,
      repeatAheadDays: c.repeatAheadDays,
      repeatUntil: c.repeatUntil,
      number: c.number,
      latest: latest.find((l) => l.seriesId === c.seriesId)?._max.number === c.number,
      next: nextRound(c.repeat, c.startDay, c.endDay),
      publishedAt: c.publishedAt,
      scoredAt: c.scoredAt,
      requested: c.requestedKey ? { by: c.requestedBy, at: c.requestedAt } : null,
      approved: c.approvedAt ? { by: c.approvedBy, at: c.approvedAt, note: c.approvalNote } : null,
      cancelled: c.cancelledAt ? { at: c.cancelledAt, reason: c.cancelReason } : null,
      entries: {
        joined: count('JOINED'),
        invited: count('INVITED'),
        declined: count('DECLINED') + count('LEFT'),
        disqualified: count('DISQUALIFIED'),
      },
      ranked: p?._count._all ?? 0,
      /** What the prizes come to as the ranking is now */
      prizeCents: p?._sum.prizeCents ?? 0,
      paidCents: paid.find((x) => x.competitionId === c.id)?._sum.amountCents ?? 0,
      changes: c.changes.map((x) => ({
        id: x.id,
        at: x.createdAt,
        by: x.createdBy?.name ?? null,
        parts: x.parts as ChangePart[],
        reason: x.reason,
        before: x.before as unknown as CompetitionTerms,
        after: x.after as unknown as CompetitionTerms,
      })),
    };
  });
}

/** One competition with what only its own page needs: the ranking's key and the sales in review. */
export async function presentCompetition(id: string, brandId: string) {
  const row = await findCompetition(id, brandId);
  const [shown, entries, inReview] = await Promise.all([
    presentCompetitions([row]),
    prisma.competitionEntry.findMany({
      where: { competitionId: id },
      select: { affiliateId: true, points: true, place: true, prizeCents: true, prizeId: true },
    }),
    salesInReview(prisma, row),
  ]);
  return {
    ...(shown[0] as (typeof shown)[number]),
    rankingKey: rankingKey(entries),
    salesInReview: inReview,
  };
}

// ─── Writing ──────────────────────────────────────────────────────

const monthDays = (zone: string) => {
  const [y, m] = localDay(new Date(), zone).split('-').map(Number) as [number, number];
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { startDay: iso(new Date(Date.UTC(y, m, 1))), endDay: iso(new Date(Date.UTC(y, m + 1, 0))) };
};

export async function createCompetition(a: {
  brandId: string;
  by: string | null;
  copyOf?: string | null;
}): Promise<string> {
  const from = a.copyOf ? await findCompetition(a.copyOf, a.brandId) : null;
  const timeZone = from?.timeZone ?? (await reportTimeZone(prisma));
  const days = monthDays(timeZone);
  const json = (v: unknown) => v as Prisma.InputJsonObject;
  const row = await prisma.competition.create({
    data: {
      brandId: a.brandId,
      createdById: a.by,
      ...days,
      timeZone,
      ...competitionBounds(days.startDay, days.endDay, timeZone),
      seriesId: crypto.randomUUID(),
      ...(from
        ? {
            name: `${from.name} (copy)`.slice(0, 80),
            names: json(from.names),
            description: from.description,
            descriptions: json(from.descriptions),
            terms: from.terms,
            termsTexts: json(from.termsTexts),
            imageKey: from.imageKey,
            imageType: from.imageType,
            imageWidth: from.imageWidth,
            imageHeight: from.imageHeight,
            join: from.join,
            affiliateIds: from.affiliateIds,
            excludedAffiliateIds: from.excludedAffiliateIds,
            partnerGroupIds: from.partnerGroupIds,
            countries: from.countries,
            showNames: from.showNames,
            showPoints: from.showPoints,
            placesShown: from.placesShown,
            notify: from.notify,
            rules: json(from.rules),
          }
        : { name: '{month} competition', rules: json(exampleRules()) }),
    },
    select: { id: true },
  });
  return row.id;
}

export interface SaveResult {
  /** Parts of the deal that changed after partners had seen it */
  parts: ChangePart[];
  changed: Record<string, { from: unknown; to: unknown }>;
}

export async function saveCompetition(a: {
  id: string;
  brandId: string;
  doc: CompetitionDoc;
  by: string | null;
}): Promise<SaveResult> {
  const { doc } = a;
  const audience = await checkDoc(doc, a.brandId);
  const now = new Date();
  const result = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM competitions WHERE id = ${a.id} FOR NO KEY UPDATE`;
      const c = await tx.competition.findFirst({ where: { id: a.id, brandId: a.brandId } });
      const was = c && readCompetitionRules(c.rules);
      if (!c || !was) throw new CompetitionError(404, 'Competition not found');
      const state = competitionState(c, now);
      const over = state === 'REVIEW' || state === 'FINISHED' || state === 'CANCELLED';
      const parts = changedParts(
        { rules: was, endDay: c.endDay, timeZone: c.timeZone },
        { rules: doc.rules, endDay: doc.endDay, timeZone: doc.timeZone },
      );
      const asks = doc.join !== c.join || doc.startDay !== c.startDay;
      if (over && (parts.length || asks || doc.rules.mastersShare !== was.mastersShare))
        throw new CompetitionError(
          409,
          'The competition is over: its days, scoring and prizes can no longer change',
        );
      if (state === 'RUNNING' && doc.startDay !== c.startDay)
        throw new CompetitionError(400, 'The competition has started, so its first day stays');
      if (state === 'RUNNING' && doc.join !== c.join)
        throw new CompetitionError(400, 'The competition has started: how partners join stays as it is');
      const bounds = competitionBounds(doc.startDay, doc.endDay, doc.timeZone);
      if ((state === 'UPCOMING' || state === 'RUNNING') && bounds.endsAt <= now)
        throw new CompetitionError(400, 'The last day can be today or later');
      const published = state !== 'DRAFT';
      if (published && parts.length && !doc.reason)
        throw new CompetitionError(
          400,
          'Partners have seen these rules: give a reason for the change, which they can read',
        );
      const repeats =
        doc.repeat !== c.repeat ||
        doc.repeatPublish !== c.repeatPublish ||
        doc.repeatAheadDays !== c.repeatAheadDays ||
        doc.repeatUntil !== c.repeatUntil;
      if (
        repeats &&
        (await tx.competition.count({ where: { seriesId: c.seriesId, number: { gt: c.number } } }))
      )
        throw new CompetitionError(409, 'The next round exists already: change the repetition there');
      if (doc.repeat !== 'NONE' && !nextRound(doc.repeat, doc.startDay, doc.endDay))
        throw new CompetitionError(400, 'The competition is too long to repeat that often');

      const { affiliates: _a, excluded: _e, reason, reasons, rules, description, terms, ...rest } = doc;
      const fields = {
        ...rest,
        description: description || null,
        terms: terms || null,
        ...audience,
        ...(!over && bounds),
        // The prize texts in other languages can change at any time; the rest was checked above
        rules,
      };
      const changed: SaveResult['changed'] = {};
      for (const [k, to] of Object.entries(fields)) {
        const from = k === 'rules' ? was : c[k as keyof typeof c];
        if (JSON.stringify(from) !== JSON.stringify(to) && k !== 'startsAt' && k !== 'endsAt')
          changed[k] = { from, to };
      }
      await tx.competition.update({
        where: { id: c.id },
        data: { ...fields, rules: rules as unknown as Prisma.InputJsonObject },
      });
      if (published && parts.length) {
        const change = await tx.competitionChange.create({
          data: {
            brandId: c.brandId,
            competitionId: c.id,
            parts,
            before: {
              rules: was,
              endDay: c.endDay,
              timeZone: c.timeZone,
            } as unknown as Prisma.InputJsonObject,
            after: {
              rules,
              endDay: doc.endDay,
              timeZone: doc.timeZone,
            } as unknown as Prisma.InputJsonObject,
            reason: reason as string,
            reasons,
            createdById: a.by,
          },
        });
        if (doc.notify)
          for (const e of await tx.competitionEntry.findMany({
            where: { competitionId: c.id, status: { in: ['JOINED', 'INVITED'] } },
            select: { affiliateId: true },
          }))
            await notify(tx, {
              kind: 'CHANGED',
              competitionId: c.id,
              affiliateId: e.affiliateId,
              key: change.id,
              at: now,
            });
      }
      return { parts: published ? parts : [], changed };
    },
    { timeout: 60_000 },
  );
  await refreshStandings(prisma, a.id);
  return result;
}

export async function publishCompetition(id: string, brandId: string): Promise<void> {
  const c = await findCompetition(id, brandId);
  const now = new Date();
  if (c.status !== 'DRAFT') throw new CompetitionError(409, 'Only a draft can be published');
  if (c.endsAt <= now) throw new CompetitionError(400, 'Its last day is over: pick later days first');
  const shown = (await presentCompetitions([c]))[0];
  if (!shown?.rules) throw new CompetitionError(409, 'The competition’s rules cannot be read');
  if (c.join === 'INVITE' && !(await prisma.competitionEntry.count({ where: { competitionId: id } })))
    throw new CompetitionError(400, 'Invite at least one partner first, under Partners');
  await prisma.competition.updateMany({
    where: { id, status: 'DRAFT' },
    data: { status: 'OPEN', publishedAt: now },
  });
  // The route works it out after answering: the announcement and the standings
}

export async function cancelCompetition(a: {
  id: string;
  brandId: string;
  reason: string;
  reasons: Record<string, string>;
}): Promise<void> {
  const c = await findCompetition(a.id, a.brandId);
  if (c.status !== 'OPEN' && c.status !== 'REVIEW')
    throw new CompetitionError(
      409,
      'Only a published competition whose prizes are not approved can be cancelled',
    );
  const now = new Date();
  const told = new Set(
    (
      await prisma.competitionEntry.findMany({
        where: { competitionId: a.id, status: { in: ['JOINED', 'INVITED'] } },
        select: { affiliateId: true },
      })
    ).map((e) => e.affiliateId),
  );
  // Everyone an automatic competition took in heard about it, with results or not
  if (c.join === 'AUTO') for (const id of await candidates(prisma, c)) told.add(id);
  await prisma.$transaction(
    async (tx) => {
      const { count } = await tx.competition.updateMany({
        where: { id: a.id, status: { in: ['OPEN', 'REVIEW'] } },
        data: { status: 'CANCELLED', cancelledAt: now, cancelReason: a.reason, cancelReasons: a.reasons },
      });
      if (!count) throw new CompetitionError(409, 'The prizes were approved just now');
      if (c.notify)
        for (const affiliateId of told)
          await notify(tx, {
            kind: 'CANCELLED',
            competitionId: a.id,
            affiliateId,
            key: `${a.id}:cancelled`,
            at: now,
          });
    },
    { timeout: 120_000 },
  );
}

export async function deleteCompetition(id: string, brandId: string): Promise<CompetitionRow> {
  const c = await findCompetition(id, brandId);
  if (c.status !== 'DRAFT')
    throw new CompetitionError(409, 'Partners have seen it: cancel it instead, its history stays');
  await prisma.competition.delete({ where: { id } });
  await dropPicture(c.imageKey);
  return c;
}

/** Deletes a picture's file when no round or copy shows it any more. */
export async function dropPicture(key: string | null): Promise<void> {
  if (key && !(await prisma.competition.count({ where: { imageKey: key } }))) await deleteCreativeFile(key);
}

export const secondPerson = approvalRequired;

// ─── For the routes ───────────────────────────────────────────────

export function competitionErrorResponse(e: unknown) {
  if (e instanceof CompetitionError) return NextResponse.json({ error: e.message }, { status: e.status });
  throw e;
}

// ─── The portal ───────────────────────────────────────────────────

/** Finished and cancelled ones stay in the partner's list this long */
const KEEP_DAYS = 365;

/** Competitions a partner may see: those they are in, and published ones that are for them. */
async function visibleTo(affiliateId: string, brandId: string, id?: string) {
  const rows = await prisma.competition.findMany({
    where: {
      brandId,
      status: { not: 'DRAFT' },
      ...(id ? { id } : { endsAt: { gt: new Date(Date.now() - KEEP_DAYS * 86_400_000) } }),
    },
    orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }],
    include: {
      entries: {
        where: { affiliateId },
        include: { penalties: { where: { removedAt: null }, orderBy: { createdAt: 'asc' } } },
      },
    },
  });
  const me = await prisma.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { id: true, partnerGroupId: true, country: true },
  });
  const forMe = (c: (typeof rows)[number]) =>
    c.join !== 'INVITE' &&
    !c.excludedAffiliateIds.includes(me.id) &&
    ((!c.affiliateIds.length && !c.partnerGroupIds.length && !c.countries.length) ||
      c.affiliateIds.includes(me.id) ||
      (!!me.partnerGroupId && c.partnerGroupIds.includes(me.partnerGroupId)) ||
      (!!me.country && c.countries.includes(me.country.toUpperCase())));
  return rows.filter((c) => c.entries.length || forMe(c));
}
type Visible = Awaited<ReturnType<typeof visibleTo>>[number];

const entryState = (c: Visible) => {
  const e = c.entries[0];
  // An automatic competition has no row for a partner without results yet, but they take part
  return e?.status ?? (c.join === 'AUTO' ? ('JOINED' as const) : null);
};

const summary = (c: Visible, currency: string, now: Date) => {
  const rules = readCompetitionRules(c.rules) as CompetitionRules;
  const e = c.entries[0];
  const won = c.status === 'FINISHED' ? rules.prizes.find((p) => p.id === e?.prizeId) : undefined;
  return {
    id: c.id,
    name: c.name,
    names: c.names as Texts,
    description: c.description,
    descriptions: c.descriptions as Texts,
    picture: pictureUrl(c),
    number: c.number,
    state: competitionState(c, now),
    startDay: c.startDay,
    endDay: c.endDay,
    timeZone: c.timeZone,
    endsAt: c.endsAt,
    join: c.join,
    currency,
    firstPrize: rules.prizes.find((p) => p.from === 1) ?? null,
    me: {
      status: entryState(c),
      place: e?.place ?? null,
      tied: e?.tied ?? false,
      points: Number(e?.points ?? 0),
      prizeCents: c.status === 'FINISHED' ? (e?.prizeCents ?? 0) : 0,
      prize: won ? { text: won.text, texts: won.texts } : null,
    },
  };
};

export async function partnerCompetitions(affiliateId: string, brandId: string, now = new Date()) {
  const [rows, brand, me] = await Promise.all([
    visibleTo(affiliateId, brandId),
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { baseCurrency: true } }),
    prisma.affiliate.findUniqueOrThrow({ where: { id: affiliateId }, select: { nickname: true } }),
  ]);
  return {
    nickname: me.nickname,
    competitions: rows
      // One they never took part in is of no interest once it is over
      .filter(
        (c) =>
          c.entries.length || ['UPCOMING', 'RUNNING'].includes(competitionState(c, now)) || c.join === 'AUTO',
      )
      .map((c) => summary(c, brand.baseCurrency, now)),
  };
}
export type PartnerCompetitions = Awaited<ReturnType<typeof partnerCompetitions>>;

/** Whether the menu shows competitions: one is open, or there is something to look back on. */
export const hasCompetitions = async (affiliateId: string, brandId: string) =>
  (await visibleTo(affiliateId, brandId)).length > 0;

/** One competition as a partner sees it: never another partner's name or points unless staff allow. */
export async function partnerCompetition(id: string, affiliateId: string, brandId: string, now = new Date()) {
  const c = (await visibleTo(affiliateId, brandId, id))[0];
  if (!c) return null;
  const rules = readCompetitionRules(c.rules) as CompetitionRules;
  const mine = c.entries[0];
  const [brand, catalogue, me, board, joined, changes, prize] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { baseCurrency: true } }),
    kpiCatalogue(prisma, brandId),
    prisma.affiliate.findUniqueOrThrow({ where: { id: affiliateId }, select: { nickname: true } }),
    c.status === 'CANCELLED'
      ? []
      : prisma.competitionEntry.findMany({
          where: { competitionId: id, place: { not: null, lte: c.placesShown } },
          orderBy: [{ place: 'asc' }, { number: 'asc' }],
          // Level partners can be more than the places shown
          take: 500,
          include: { affiliate: { select: { nickname: true, user: { select: { name: true } } } } },
        }),
    prisma.competitionEntry.count({ where: { competitionId: id, status: 'JOINED' } }),
    prisma.competitionChange.findMany({ where: { competitionId: id }, orderBy: { createdAt: 'desc' } }),
    prisma.commission.findFirst({
      where: { competitionId: id, affiliateId },
      select: { status: true, amountCents: true, maturesAt: true },
    }),
  ]);
  const kpi = (key: string) => {
    const k = catalogue.find((x) => x.key === key);
    return { key, label: k?.label ?? key, kind: k?.kind ?? ('number' as const) };
  };
  const terms = (r: CompetitionRules) => ({
    score: r.score.map((s) => ({ ...kpi(s.kpi), points: s.points, per: s.per })),
    tie: r.tie,
    tieKpi: r.tie === 'KPI' && r.tieKpi ? kpi(r.tieKpi) : null,
    minPoints: r.minPoints,
    countFrom: r.countFrom,
    prizes: r.prizes.map(({ from, to, cents, text, texts }) => ({ from, to, cents, text, texts })),
    holdDays: r.holdDays,
  });
  const prizeOf = (prizeId: string | null) => {
    const p = rules.prizes.find((x) => x.id === prizeId);
    return p ? { text: p.text, texts: p.texts } : null;
  };
  return {
    ...summary(c, brand.baseCurrency, now),
    nickname: me.nickname,
    terms: c.terms,
    termsTexts: c.termsTexts as Texts,
    rules: terms(rules),
    showNames: c.showNames,
    showPoints: c.showPoints,
    placesShown: c.placesShown,
    scoredAt: c.scoredAt,
    partners: joined,
    cancelReason: c.cancelReason,
    cancelReasons: c.cancelReasons as Texts,
    board: board.map((e) => ({
      place: e.place as number,
      tied: e.tied,
      me: e.affiliateId === affiliateId,
      name: c.showNames ? e.affiliate.user.name : e.affiliate.nickname,
      number: e.number,
      points: c.showPoints || e.affiliateId === affiliateId ? Number(e.points) : null,
      prizeCents: e.prizeCents,
      prize: prizeOf(e.prizeId),
    })),
    mine: {
      number: mine?.number ?? null,
      reason: mine?.reason ?? null,
      reasons: (mine?.reasons ?? {}) as Texts,
      earned: Number(mine?.earnedPoints ?? 0),
      lines: scoreLines(rules.score, (mine?.kpiValues ?? {}) as Record<string, number>).map((l) => ({
        ...kpi(l.kpi),
        value: l.value,
        points: l.points,
      })),
      penalties: (mine?.penalties ?? []).map((p) => ({
        points: p.points,
        reason: p.reason,
        reasons: p.reasons as Texts,
        at: p.createdAt,
      })),
      /** What their place would win as the ranking is now */
      prizeCents: mine?.prizeCents ?? 0,
      prize: prizeOf(mine?.prizeId ?? null),
      paid: prize && { status: prize.status, cents: prize.amountCents, from: prize.maturesAt },
    },
    changes: changes.map((x) => {
      const before = x.before as unknown as CompetitionTerms;
      return {
        at: x.createdAt,
        parts: x.parts as ChangePart[],
        reason: x.reason,
        reasons: x.reasons as Texts,
        before: { ...terms(before.rules), endDay: before.endDay, timeZone: before.timeZone },
      };
    }),
  };
}
export type PartnerCompetition = NonNullable<Awaited<ReturnType<typeof partnerCompetition>>>;
