/**
 * Refer a friend (SPEC RAF-1 to RAF-3, BEY-15) for the admin: the settings staff change.
 *
 * Four parts, each saved on its own:
 *   settings, fraud, look   count at once
 *   rules                   who may take part, what is given and when. They count from a date staff
 *                           choose, never in the past, as a new version; the rewards already made
 *                           keep the terms they were made with. One planned change waits at a time.
 *                           Until the programme first runs, saving just replaces the draft.
 * With "plan changes need a second person" on (COM-13), new rules wait for someone else with
 * plans.approve, like commission and loyalty plans.
 */
import type { Prisma } from '@fb/db';
import {
  friendFraudSchema,
  friendLookSchema,
  friendRulesSchema,
  friendSettingsSchema,
  fxRate,
  readFriendRules,
} from '@fb/engine';
import { PORTAL_LANGUAGE_KEYS } from '@fb/i18n';
import {
  FriendError,
  friendCashAllowed,
  friendLinkKey,
  friendProgram,
  friendRulesAt,
  friendTrackerUrl,
} from '@fb/ingest';
import { findPlatform, isTraderPlatform, listTraderPlatforms } from '@fb/platforms';
import {
  EXAMPLE_RULES,
  type FriendRules,
  givesCash,
  rewardCostCents,
  rewardRowFor,
} from '@fb/shared/friends';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { API_PUBLIC_URL } from '@/lib/integrations';
import { offeredLanguages } from '@/lib/languages';
import { landingError, linkSettings } from '@/lib/links';
import { approvalRequired } from '@/lib/plan-changes';
import { prisma } from '@/lib/prisma';

type Tx = Prisma.TransactionClient;
const json = (v: unknown) => v as Prisma.InputJsonObject;

const person = { select: { id: true, name: true, email: true } } as const;
const versionInclude = { createdBy: person, decidedBy: person } as const;
type VersionRow = Prisma.FriendRulesVersionGetPayload<{ include: typeof versionInclude }>;

/** In force, planned (approved, for later) and waiting for approval. */
function sortVersions(rows: VersionRow[], now: Date) {
  const approved = rows.filter((v) => v.status === 'APPROVED');
  return {
    inForce: approved.find((v) => v.effectiveFrom <= now) ?? null,
    planned: approved.find((v) => v.effectiveFrom > now) ?? null,
    waiting: rows.find((v) => v.status === 'PENDING') ?? null,
  };
}
const versionsOf = (db: Tx | typeof prisma, brandId: string) =>
  db.friendRulesVersion.findMany({
    where: { brandId },
    orderBy: { version: 'desc' },
    include: versionInclude,
  });

/** Nothing has happened under the rules yet, so they can still be rewritten. */
const isDraft = async (db: Tx | typeof prisma, brandId: string) =>
  !(await db.friendProgram.findFirst({ where: { brandId, enabled: true }, select: { brandId: true } })) &&
  !(await db.friendReferral.findFirst({ where: { brandId }, select: { id: true } }));

// ─── Reading ─────────────────────────────────────────────────────────

/** A product's price in the base currency, for what a reward costs; null without a rate. */
async function pricesInBase(products: { id: string; priceCents: number; currency: string }[], base: string) {
  const now = new Date();
  const codes = [...new Set(products.map((p) => p.currency))];
  const rates = new Map(
    await Promise.all(codes.map(async (c) => [c, await fxRate(prisma, c, base, now)] as const)),
  );
  return new Map(
    products.map((p) => {
      const rate = rates.get(p.currency);
      return [p.id, rate == null ? null : Math.round(p.priceCents * rate)];
    }),
  );
}

export async function friendAdminView(brandId: string) {
  const now = new Date();
  const [program, row, rows, products, brand, languages, secondPerson, trackerUrl, links, draft] =
    await Promise.all([
      friendProgram(prisma, brandId),
      prisma.friendProgram.findUnique({ where: { brandId } }),
      versionsOf(prisma, brandId),
      prisma.product.findMany({
        where: { brandId },
        orderBy: [{ active: 'desc' }, { priceCents: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, type: true, priceCents: true, currency: true, active: true },
        take: 500,
      }),
      prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { baseCurrency: true, name: true } }),
      offeredLanguages(),
      approvalRequired(),
      friendTrackerUrl(prisma, brandId),
      linkSettings(prisma, brandId),
      isDraft(prisma, brandId),
    ]);
  const [endpoints, connectors, prices, counts] = await Promise.all([
    prisma.webhookEndpoint.count({
      where: { brandId, isActive: true, events: { has: 'friend_reward.given' } },
    }),
    prisma.connector.findMany({
      where: { brandId, status: { in: ['ACTIVE', 'ERROR'] } },
      select: { platform: true },
    }),
    pricesInBase(products, brand.baseCurrency),
    prisma.friendReward.groupBy({ by: ['status'], where: { brandId }, _count: { _all: true } }),
  ]);
  const v = sortVersions(rows, now);
  const shown = (x: VersionRow | null) =>
    x && {
      id: x.id,
      version: x.version,
      effectiveFrom: x.effectiveFrom,
      note: x.note,
      status: x.status,
      createdBy: x.createdBy,
      createdAt: x.createdAt,
      decidedBy: x.decidedBy,
      decidedAt: x.decidedAt,
      rules: readFriendRules(x.rules) ?? EXAMPLE_RULES,
    };
  const editing = v.waiting ?? v.planned ?? v.inForce;
  return {
    enabled: program.enabled,
    draft,
    settings: program.settings,
    fraud: program.fraud,
    look: program.look,
    /** What the form starts with: the newest rules that still count, or the example */
    rules: readFriendRules(editing?.rules) ?? EXAMPLE_RULES,
    inForce: shown(v.inForce),
    planned: shown(v.planned),
    waiting: shown(v.waiting),
    versions: rows.map((x) => ({ ...shown(x), rules: undefined })),
    widgetKey: {
      changedAt: row?.widgetKeyChangedAt ?? null,
      oldUntil: row?.oldWidgetKeyUntil && row.oldWidgetKeyUntil > now ? row.oldWidgetKeyUntil : null,
    },
    products: products.map((p) => ({ ...p, baseCents: prices.get(p.id) ?? null })),
    platforms: listTraderPlatforms().map((p) => ({ key: p.key, name: p.name })),
    currency: brand.baseCurrency,
    brandName: brand.name,
    languages,
    secondPerson,
    cashAllowed: friendCashAllowed(),
    trackerUrl,
    apiUrl: API_PUBLIC_URL,
    landing: { url: links.landingUrl, hosts: links.allowedHosts },
    /** Whether a webhook tells the website of rewards, and a platform takes codes */
    websiteTold: endpoints > 0,
    codesPushed: connectors.some((c) => !!findPlatform(c.platform)?.createPromoCodes),
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) as Record<string, number>,
  };
}
export type FriendAdminView = Awaited<ReturnType<typeof friendAdminView>>;

// ─── Writing ─────────────────────────────────────────────────────────

export const friendSaveSchema = z.discriminatedUnion('part', [
  z.object({ part: z.literal('settings'), value: friendSettingsSchema }).strict(),
  z.object({ part: z.literal('fraud'), value: friendFraudSchema }).strict(),
  z.object({ part: z.literal('look'), value: friendLookSchema }).strict(),
  z
    .object({
      part: z.literal('rules'),
      value: friendRulesSchema,
      /** From when; default now */
      effectiveFrom: z.coerce.date().nullish(),
      note: z.string().trim().max(500).nullish(),
    })
    .strict(),
]);
export type FriendSave = z.infer<typeof friendSaveSchema>;
export interface FriendSaveResult {
  /** rules: what happened to them; the other parts count at once */
  outcome: 'saved' | 'unchanged' | 'planned' | 'waiting';
  effectiveFrom: Date | null;
  changed: Record<string, { from: unknown; to: unknown }>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
/** Keys in one order, so a value read back from the database compares equal */
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, sorted(x)]),
    );
  return v;
}
function changes(from: object, to: object): FriendSaveResult['changed'] {
  const was = from as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(to).flatMap(([k, v]) => (same(was[k], v) ? [] : [[k, { from: was[k], to: v }]])),
  );
}

export async function saveFriendPart(a: {
  brandId: string;
  by: string | null;
  save: FriendSave;
}): Promise<FriendSaveResult> {
  const { save, brandId } = a;
  if (save.part === 'rules') return saveRules({ ...a, save });
  if (save.part === 'settings') {
    const s = save.value;
    const { allowedHosts } = await linkSettings(prisma, brandId);
    const bad = landingError(s.landingUrl ?? undefined, allowedHosts);
    if (bad) throw new FriendError(400, bad);
    if (!isTraderPlatform(s.traderPlatform)) throw new FriendError(400, 'Choose a platform from the list');
  }
  if (save.part === 'look') {
    const unknown = Object.keys(save.value.texts).find(
      (l) => !(PORTAL_LANGUAGE_KEYS as readonly string[]).includes(l),
    );
    if (unknown) throw new FriendError(400, `“${unknown}” is not a language of the portal`);
  }
  const before = (await friendProgram(prisma, brandId))[save.part];
  const changed = changes(before, save.value);
  if (!Object.keys(changed).length) return { outcome: 'unchanged', effectiveFrom: null, changed };
  await prisma.friendProgram.upsert({
    where: { brandId },
    create: { brandId, [save.part]: json(save.value) },
    update: { [save.part]: json(save.value) },
  });
  return { outcome: 'saved', effectiveFrom: null, changed };
}

async function checkRules(rules: FriendRules, brandId: string) {
  if (givesCash(rules) && !friendCashAllowed())
    throw new FriendError(
      400,
      'Cash rewards are switched off on this server until the lawyer has answered (FRIENDS_ALLOW_CASH)',
    );
  const ids = [...new Set(rules.rewards.flatMap((r) => r.productIds))];
  if ((await prisma.product.count({ where: { brandId, id: { in: ids } } })) < ids.length)
    throw new FriendError(400, 'A product in the list no longer exists');
}

async function saveRules(a: {
  brandId: string;
  by: string | null;
  save: Extract<FriendSave, { part: 'rules' }>;
}): Promise<FriendSaveResult> {
  const { brandId, save } = a;
  await checkRules(save.value, brandId);
  const second = await approvalRequired();
  await prisma.friendProgram.upsert({ where: { brandId }, create: { brandId }, update: {} });
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT brand_id FROM friend_programs WHERE brand_id = ${brandId} FOR NO KEY UPDATE`;
    const now = new Date();
    const rows = await versionsOf(tx, brandId);
    const v = sortVersions(rows, now);
    const base = v.waiting ?? v.planned ?? v.inForce;
    const from = readFriendRules(base?.rules);
    const changed = changes(from ?? {}, save.value);
    const draft = await isDraft(tx, brandId);
    const asked = save.effectiveFrom ?? now;
    const dateMoves = !draft && !!save.effectiveFrom && !!base && base.effectiveFrom > now;
    if (base && !Object.keys(changed).length && !dateMoves)
      return { outcome: 'unchanged', effectiveFrom: null, changed };
    const status = second ? ('PENDING' as const) : ('APPROVED' as const);
    const data = {
      rules: json(save.value),
      note: save.note || null,
      createdById: a.by,
      createdAt: now,
      status,
      decidedById: null,
      decidedAt: null,
    };
    if (draft) {
      // Nobody has joined: there is one set of rules, and it counts from now
      await tx.friendRulesVersion.deleteMany({ where: { brandId, id: { not: base?.id ?? '' } } });
      if (base)
        await tx.friendRulesVersion.update({ where: { id: base.id }, data: { ...data, effectiveFrom: now } });
      else await tx.friendRulesVersion.create({ data: { ...data, brandId, version: 1, effectiveFrom: now } });
      return { outcome: second ? 'waiting' : 'saved', effectiveFrom: now, changed };
    }
    if (v.waiting)
      throw new FriendError(
        409,
        'A change of the rules already waits for approval. Withdraw it first, or wait for the decision.',
      );
    // A minute or two in the past is "now"; anything earlier would change what was earned
    if (asked.getTime() < now.getTime() - 5 * 60_000)
      throw new FriendError(400, 'A change can count from now or later, not from a day in the past');
    const effectiveFrom = asked > now ? asked : now;
    if (!second) await dropPlanned(tx, brandId, v.planned?.id, a.by, now);
    await tx.friendRulesVersion.create({
      data: { ...data, brandId, version: (rows[0]?.version ?? 0) + 1, effectiveFrom },
    });
    return {
      outcome: second ? 'waiting' : effectiveFrom > now ? 'planned' : 'saved',
      effectiveFrom,
      changed,
    };
  });
}

/** A newer change takes the place of the one that was planned. */
async function dropPlanned(tx: Tx, brandId: string, id: string | undefined, by: string | null, now: Date) {
  if (id)
    await tx.friendRulesVersion.updateMany({
      where: { id, brandId, effectiveFrom: { gt: now } },
      data: { status: 'REJECTED', decidedAt: now, decidedById: by },
    });
}

/**
 * A second person approves or rejects new rules; whoever manages the programme can withdraw a
 * change that does not count yet.
 */
export async function decideFriendRules(a: {
  brandId: string;
  versionId: string;
  action: 'approve' | 'reject' | 'withdraw';
  note?: string | null;
  by: string | null;
}): Promise<{ version: number; effectiveFrom: Date }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT brand_id FROM friend_programs WHERE brand_id = ${a.brandId} FOR NO KEY UPDATE`;
    const now = new Date();
    const rows = await versionsOf(tx, a.brandId);
    const version = rows.find((v) => v.id === a.versionId);
    if (!version) throw new FriendError(404, 'These rules were not found');
    const { planned, inForce } = sortVersions(rows, now);
    const waiting = version.status === 'PENDING';
    if (a.action === 'withdraw') {
      if (!waiting && version.id !== planned?.id)
        throw new FriendError(409, 'Only a change that does not count yet can be withdrawn');
    } else {
      if (!waiting) throw new FriendError(409, 'This was decided already');
      if (a.by && version.createdById === a.by)
        throw new FriendError(403, 'You asked for this, so someone else has to approve or reject it');
    }
    const note = a.note || version.note;
    if (a.action !== 'approve') {
      await tx.friendRulesVersion.update({
        where: { id: version.id },
        data: { status: 'REJECTED', decidedById: a.by, decidedAt: now, note },
      });
      return { version: version.version, effectiveFrom: version.effectiveFrom };
    }
    if (givesCash(readFriendRules(version.rules) ?? EXAMPLE_RULES) && !friendCashAllowed())
      throw new FriendError(400, 'Cash rewards are switched off on this server (FRIENDS_ALLOW_CASH)');
    // Approved after its day: it counts from now
    const effectiveFrom = version.effectiveFrom > now ? version.effectiveFrom : now;
    if (inForce || planned) await dropPlanned(tx, a.brandId, planned?.id, a.by, now);
    await tx.friendRulesVersion.update({
      where: { id: version.id },
      data: { status: 'APPROVED', effectiveFrom, decidedById: a.by, decidedAt: now, note },
    });
    return { version: version.version, effectiveFrom };
  });
}

/** On: links, the widget and rewards work. Off: nobody new joins; rewards already earned go on. */
export async function switchFriends(brandId: string, on: boolean): Promise<void> {
  const now = new Date();
  if (on) {
    const { settings } = await friendProgram(prisma, brandId);
    if (!(await friendRulesAt(prisma, brandId, now)))
      throw new FriendError(
        409,
        (await prisma.friendRulesVersion.count({ where: { brandId, status: 'PENDING' } }))
          ? 'The rules wait for a second person to approve them. Switch the programme on after that.'
          : 'Look at the rules and save them first',
      );
    if (!isTraderPlatform(settings.traderPlatform))
      throw new FriendError(409, 'Choose whose trader IDs your website signs first');
    // The tracker only reads this key, so it has to be there before the first link is opened
    await friendLinkKey(prisma, brandId);
  }
  await prisma.friendProgram.update({ where: { brandId }, data: { enabled: on } });
}

/** What rules would cost: per product, and on what friends bought in the last 90 days. */
export async function previewFriendRules(brandId: string, rules: FriendRules) {
  await checkRules(rules, brandId);
  const [products, brand, past] = await Promise.all([
    prisma.product.findMany({
      where: { brandId, active: true },
      orderBy: [{ priceCents: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, type: true, priceCents: true, currency: true },
      take: 500,
    }),
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { baseCurrency: true } }),
    prisma.friendReward.findMany({
      where: {
        brandId,
        purchasedAt: { gte: new Date(Date.now() - 90 * 86_400_000) },
        status: { in: ['WAITING', 'REVIEW', 'TO_APPROVE', 'APPROVED', 'GIVEN'] },
      },
      select: {
        eventId: true,
        kind: true,
        percent: true,
        amountCents: true,
        saleCents: true,
        event: { select: { productId: true } },
      },
      take: 20_000,
    }),
  ]);
  const prices = await pricesInBase(products, brand.baseCurrency);
  const sales = new Map(past.map((r) => [r.eventId, r]));
  return {
    currency: brand.baseCurrency,
    products: products
      .filter((p) => p.type !== 'ADDON' && (p.type !== 'RESET' || rules.resets))
      .map((p) => {
        const row = rewardRowFor(rules, p.id);
        const price = prices.get(p.id) ?? null;
        const counts = price == null || price >= rules.minSaleCents;
        const mine = price == null || !counts ? null : rewardCostCents(row?.referrer ?? null, price);
        const friend = price == null || !counts ? null : rewardCostCents(row?.friend ?? null, price);
        return {
          id: p.id,
          name: p.name,
          priceCents: price,
          counts: counts && !!row,
          referrer: row?.referrer ?? null,
          friend: row?.friend ?? null,
          referrerCents: mine,
          friendCents: friend,
          percent: price && mine != null && friend != null ? ((mine + friend) / price) * 100 : null,
        };
      }),
    past: {
      days: 90,
      purchases: sales.size,
      saleCents: [...sales.values()].reduce((s, r) => s + r.saleCents, 0),
      wasCents: past.reduce(
        (s, r) =>
          s +
          (r.kind === 'DISCOUNT' ? Math.round((r.saleCents * (r.percent ?? 0)) / 100) : (r.amountCents ?? 0)),
        0,
      ),
      nowCents: [...sales.values()].reduce((s, r) => {
        const row = rewardRowFor(rules, r.event.productId);
        if (!row || r.saleCents < rules.minSaleCents) return s;
        return s + rewardCostCents(row.referrer, r.saleCents) + rewardCostCents(row.friend, r.saleCents);
      }, 0),
    },
  };
}
export type FriendPreview = Awaited<ReturnType<typeof previewFriendRules>>;

// ─── For the routes ──────────────────────────────────────────────────

export function friendErrorResponse(e: unknown) {
  if (e instanceof FriendError) return NextResponse.json({ error: e.message }, { status: e.status });
  throw e;
}
export const friendInputError = (e: z.ZodError) =>
  NextResponse.json({ error: e.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
