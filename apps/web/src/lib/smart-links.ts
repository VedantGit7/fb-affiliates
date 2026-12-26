/**
 * Smart links (TRK-11) on the database: what staff or a partner may save, saving the rules so a
 * page keeps its results when the rules around it change, and the results per page. The
 * programme's own smart links have no partner and are offered to all of them; a partner's own are
 * theirs alone. The tracker does the routing (`@fb/shared/smart-links`).
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { isCountry, normaliseCountry } from '@fb/shared/countries';
import { isLanguage } from '@fb/shared/marketing';
import {
  DEVICE_KEYS,
  type DeviceKey,
  MAX_SMART_PAGES,
  MAX_SMART_RULES,
  MAX_SMART_WEIGHT,
  smartRulesProblem,
} from '@fb/shared/smart-links';
import { addDays, dayBounds } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { z } from 'zod';
import { landingError, linkSettings, newShortCode } from '@/lib/links';
import type { Range } from '@/lib/marketing';

export const MAX_PROGRAMME_SMART_LINKS = 100;
export const MAX_PARTNER_SMART_LINKS = 50;

const unique = <T>(list: T[]) => [...new Set(list)];
const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

const target = z.object({
  /** Kept when the page stays the same, so its results stay with it */
  id: z.string().max(40).optional(),
  landingPageId: z.preprocess(blank, z.string().max(40).nullable().optional()),
  url: z.preprocess(
    blank,
    z
      .string()
      .trim()
      .max(2048)
      .url('Enter a full address, e.g. https://fundedbeyond.com/challenges')
      .nullable()
      .optional(),
  ),
  weight: z
    .number('A share is a whole number')
    .int('A share is a whole number')
    .min(0, 'A share cannot be below 0')
    .max(MAX_SMART_WEIGHT, `A share is at most ${MAX_SMART_WEIGHT}`)
    .default(1),
});

const rule = z.object({
  id: z.string().max(40).optional(),
  countries: z
    .array(z.string().refine(isCountry, 'Choose countries from the list'))
    .max(250)
    .default([])
    .transform((v) => unique(v.flatMap((c) => normaliseCountry(c) ?? []))),
  devices: z
    .array(z.enum(DEVICE_KEYS as [DeviceKey, ...DeviceKey[]], 'Choose devices from the list'))
    .default([])
    // Every device is the same as none chosen
    .transform((v) => (unique(v).length === DEVICE_KEYS.length ? [] : unique(v))),
  languages: z
    .array(z.string().toLowerCase().refine(isLanguage, 'Choose languages from the list'))
    .max(60)
    .default([])
    .transform(unique),
  targets: z.array(target).max(MAX_SMART_PAGES, `At most ${MAX_SMART_PAGES} pages in a rule`),
});

export const smartLinkInput = z.object({
  name: z.string().trim().min(1, 'Give the smart link a name').max(80),
  description: z.preprocess(blank, z.string().trim().max(500).nullable().optional()),
  isActive: z.boolean().optional(),
  rules: z.array(rule).max(MAX_SMART_RULES, `At most ${MAX_SMART_RULES} rules`),
});
export type SmartLinkInput = z.infer<typeof smartLinkInput>;

export class SmartLinkError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Who the smart link belongs to: the programme (null) or one partner. */
export interface Owner {
  brandId: string;
  affiliateId: string | null;
}

async function checkRules(db: PrismaClient, owner: Owner, rules: SmartLinkInput['rules']) {
  const problem = smartRulesProblem(rules);
  if (problem) throw new SmartLinkError(problem);
  const { allowedHosts } = await linkSettings(db, owner.brandId);
  const pageIds = unique(rules.flatMap((r) => r.targets.flatMap((t) => t.landingPageId ?? [])));
  const pages = await db.landingPage.findMany({
    where: { id: { in: pageIds }, brandId: owner.brandId },
    select: { id: true },
  });
  const known = new Set(pages.map((p) => p.id));
  for (const [i, r] of rules.entries()) {
    const seen = new Set<string>();
    for (const t of r.targets) {
      if (t.landingPageId && t.url)
        throw new SmartLinkError(`Rule ${i + 1}: choose a page or type an address`);
      if (t.landingPageId && !known.has(t.landingPageId))
        throw new SmartLinkError(`Rule ${i + 1}: that landing page was not found`);
      const bad = t.url ? landingError(t.url, allowedHosts) : null;
      if (bad) throw new SmartLinkError(`Rule ${i + 1}: ${bad}`);
      const page = t.landingPageId ?? t.url ?? '';
      if (seen.has(page)) throw new SmartLinkError(`Rule ${i + 1} has the same page twice`);
      seen.add(page);
    }
  }
}

type Page = { landingPageId?: string | null; url?: string | null };
const samePage = (a: Page, b: Page) =>
  (a.landingPageId ?? null) === (b.landingPageId ?? null) && (a.url ?? null) === (b.url ?? null);

/**
 * Puts the rules in place. A rule or page sent with its ID is kept (a page only while it is still
 * the same page), so its clicks stay with it and visitors keep the page they were given.
 */
async function putRules(tx: Prisma.TransactionClient, smartLinkId: string, rules: SmartLinkInput['rules']) {
  const current = await tx.smartLinkRule.findMany({ where: { smartLinkId }, include: { targets: true } });
  const oldRules = new Map(current.map((r) => [r.id, r]));
  const keptRules = new Set<string>();
  for (const [position, r] of rules.entries()) {
    const old = r.id && !keptRules.has(r.id) ? oldRules.get(r.id) : undefined;
    const data = { position, countries: r.countries, devices: r.devices, languages: r.languages };
    const saved = old
      ? await tx.smartLinkRule.update({ where: { id: old.id }, data, select: { id: true } })
      : await tx.smartLinkRule.create({ data: { ...data, smartLinkId }, select: { id: true } });
    const ruleId = saved.id;
    keptRules.add(ruleId);
    const keptTargets = new Set<string>();
    for (const [at, t] of r.targets.entries()) {
      const was = old?.targets.find((x) => x.id === t.id && samePage(x, t) && !keptTargets.has(x.id));
      const page = { landingPageId: t.landingPageId ?? null, url: t.url ?? null };
      const put = was
        ? await tx.smartLinkTarget.update({ where: { id: was.id }, data: { position: at, weight: t.weight } })
        : await tx.smartLinkTarget.create({ data: { ruleId, position: at, weight: t.weight, ...page } });
      keptTargets.add(put.id);
    }
    await tx.smartLinkTarget.deleteMany({ where: { ruleId, id: { notIn: [...keptTargets] } } });
  }
  await tx.smartLinkRule.deleteMany({ where: { smartLinkId, id: { notIn: [...keptRules] } } });
}

export async function createSmartLink(db: PrismaClient, owner: Owner, input: SmartLinkInput) {
  await checkRules(db, owner, input.rules);
  const max = owner.affiliateId ? MAX_PARTNER_SMART_LINKS : MAX_PROGRAMME_SMART_LINKS;
  const have = await db.smartLink.count({
    where: { brandId: owner.brandId, affiliateId: owner.affiliateId },
  });
  if (have >= max) throw new SmartLinkError(`At most ${max} smart links`);
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        const made = await tx.smartLink.create({
          data: {
            ...owner,
            code: newShortCode(),
            name: input.name,
            description: input.description ?? null,
            isActive: input.isActive ?? true,
          },
          select: { id: true, code: true, name: true },
        });
        await putRules(tx, made.id, input.rules);
        return made;
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002' || attempt >= 4) throw err;
    }
  }
}

/** Changes the owner's own smart link; only what is given changes. */
export async function updateSmartLink(
  db: PrismaClient,
  owner: Owner,
  id: string,
  input: Partial<SmartLinkInput>,
) {
  const link = await db.smartLink.findFirst({ where: { id, ...owner }, select: { id: true, name: true } });
  if (!link) throw new SmartLinkError('Smart link not found', 404);
  if (input.rules) await checkRules(db, owner, input.rules);
  await db.$transaction(async (tx) => {
    await tx.smartLink.update({
      where: { id },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
      },
    });
    if (input.rules) await putRules(tx, id, input.rules);
  });
  return link;
}

/**
 * Removes the owner's own smart link. One that was used is turned off instead: links with it are
 * already out there (they go to their usual page), and its results stay.
 */
export async function removeSmartLink(db: PrismaClient, owner: Owner, id: string) {
  const link = await db.smartLink.findFirst({
    where: { id, ...owner },
    select: { id: true, name: true, _count: { select: { clicks: true } } },
  });
  if (!link) throw new SmartLinkError('Smart link not found', 404);
  if (link._count.clicks > 0) {
    await db.smartLink.update({ where: { id }, data: { isActive: false } });
    return { ...link, removed: false };
  }
  await db.smartLink.delete({ where: { id } });
  return { ...link, removed: true };
}

// ─── Results per page ────────────────────────────────────────────

export interface SmartResult {
  clicks: number;
  uniqueClicks: number;
  signups: number;
  buyers: number;
}
const none = (): SmartResult => ({ clicks: 0, uniqueClicks: 0, signups: 0, buyers: 0 });

/** Human clicks per smart link and page in the period, with the traders those clicks brought. */
async function resultsPerPage(db: PrismaClient, ids: string[], range: Range, affiliateId: string | null) {
  const out = new Map<string, SmartResult>();
  if (!ids.length) return out;
  const { from: start, to: end } = dayBounds(range.from, addDays(range.to, 1), await reportTimeZone(db));
  const rows = await db.$queryRaw<
    {
      link: string;
      target: string | null;
      clicks: bigint;
      uniques: bigint;
      signups: bigint;
      buyers: bigint;
    }[]
  >`
    SELECT k.smart_link_id AS link, k.smart_target_id AS target,
           count(DISTINCT k.id) AS clicks,
           count(DISTINCT k.id) FILTER (WHERE k.is_unique) AS uniques,
           count(t.id) AS signups,
           count(t.id) FILTER (WHERE t.first_purchase_at IS NOT NULL) AS buyers
    FROM clicks k LEFT JOIN traders t ON t.click_id = k.id
    WHERE k.smart_link_id = ANY(${ids}::text[]) AND NOT k.is_bot
      AND k.created_at >= ${start} AND k.created_at < ${end}
      AND (${affiliateId}::text IS NULL OR k.affiliate_id = ${affiliateId})
    GROUP BY 1, 2`;
  for (const r of rows)
    out.set(`${r.link}:${r.target ?? ''}`, {
      clicks: Number(r.clicks),
      uniqueClicks: Number(r.uniques),
      signups: Number(r.signups),
      buyers: Number(r.buyers),
    });
  return out;
}

/**
 * Smart links with their rules, and each page's results in the period: everyone's for the
 * programme's view, one partner's own for `resultsFor`, or none with `withResults: false`.
 */
export async function listSmartLinks(
  db: PrismaClient,
  where: Prisma.SmartLinkWhereInput,
  opts: { range: Range; resultsFor: string | null; withResults?: boolean },
) {
  const links = await db.smartLink.findMany({
    where,
    orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
    include: {
      rules: {
        orderBy: { position: 'asc' },
        include: {
          targets: {
            orderBy: { position: 'asc' },
            include: { landingPage: { select: { name: true, url: true, isActive: true } } },
          },
        },
      },
    },
  });
  const show = opts.withResults !== false;
  const ids = links.map((l) => l.id);
  const found = show
    ? await resultsPerPage(db, ids, opts.range, opts.resultsFor)
    : new Map<string, SmartResult>();
  return links.map((l) => ({
    id: l.id,
    code: l.code,
    name: l.name,
    description: l.description,
    isActive: l.isActive,
    /** The programme's, offered to every partner; else a partner's own */
    programme: l.affiliateId === null,
    createdAt: l.createdAt.toISOString(),
    rules: l.rules.map((r) => ({
      id: r.id,
      countries: r.countries,
      devices: r.devices,
      languages: r.languages,
      targets: r.targets.map((t) => ({
        id: t.id,
        landingPageId: t.landingPageId,
        url: t.url,
        weight: t.weight,
        page: t.landingPage,
        results: show ? (found.get(`${l.id}:${t.id}`) ?? none()) : null,
      })),
    })),
    /** Visitors no rule matched, and those sent to pages since taken out of the rules */
    other: show ? (found.get(`${l.id}:`) ?? none()) : null,
  }));
}
export type SmartLinkView = Awaited<ReturnType<typeof listSmartLinks>>[number];
