/**
 * Loyalty plans (SPEC GAM-1) for the admin: what staff enter, saved, started, changed and shown.
 *
 * One form holds everything. What partners only read (names, colours, icons, texts), who takes
 * part and whether they are told change at once. The rules (conditions, rewards, period, grace)
 * of a running plan change as a new dated version: from the date staff choose, never in the past,
 * so nothing already earned moves. One planned change waits at a time; a newer one replaces it.
 * With "plan changes need a second person" on (COM-13), starting a plan and every new version
 * wait for someone else with plans.approve.
 */
import type { Prisma } from '@fb/db';
import {
  LoyaltyError,
  loyaltyRulesSchema,
  loyaltyStatus,
  periodOf,
  readLoyaltyRules,
  readVersions,
  settleLoyalty,
} from '@fb/engine';
import { PORTAL_LANGUAGE_KEYS } from '@fb/i18n';
import { queueLoyaltyNotice } from '@fb/mail';
import { normaliseCountry } from '@fb/shared/countries';
import { usesCommissionKpis } from '@fb/shared/kpi';
import {
  EXAMPLE_LEVELS,
  exampleRules,
  LEVEL_ICONS,
  type LoyaltyConditions,
  type LoyaltyRules,
  loyaltyKpis,
  progressOf,
  versionAt,
} from '@fb/shared/loyalty';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeFormulaKpis, kpiCatalogue, unknownPlanKpis } from '@/lib/kpi-dictionary';
import { approvalRequired } from '@/lib/plan-changes';
import { prisma } from '@/lib/prisma';
import { resolveAffiliates } from '@/lib/promotions-db';

type Tx = Prisma.TransactionClient;

export class LoyaltyPlanError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LoyaltyPlanError';
  }
}

// ─── What staff enter ─────────────────────────────────────────────

/** The same text in other portal languages; empty ones are dropped and show the English text */
const translations = (max: number) =>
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

const { levels: _levels, ...settings } = loyaltyRulesSchema.shape;
const levelRules = loyaltyRulesSchema.shape.levels.element.shape;

export const loyaltyDocSchema = z
  .object({
    name: z.string().trim().min(2, 'Give the plan a name').max(80),
    names: translations(80),
    description: z.string().trim().max(1000).nullish(),
    descriptions: translations(1000),
    priority: z.number().int().min(1).max(999).default(100),
    notify: z.boolean().default(true),
    /** IDs or referral codes */
    affiliates: z.array(z.string().trim().min(1).max(64)).max(500).default([]),
    excluded: z.array(z.string().trim().min(1).max(64)).max(500).default([]),
    partnerGroupIds: z.array(z.string().min(1).max(64)).max(50).default([]),
    countries: z.array(z.string().trim().min(2).max(3)).max(250).default([]),
    ...settings,
    levels: z
      .array(
        z
          .object({
            name: z.string().trim().min(1, 'Every level needs a name').max(40),
            names: translations(40),
            description: z.string().trim().max(500).nullish(),
            descriptions: translations(500),
            colour: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Pick a colour'),
            icon: z.enum(LEVEL_ICONS),
            /** An existing level's ID, or "new-…" */
            ...levelRules,
          })
          .strict(),
      )
      .min(1, 'A plan needs at least one level')
      .max(12),
    /** A change of the rules of a running plan: from when (default: the next period) */
    effectiveFrom: z.coerce.date().nullish(),
    note: z.string().trim().max(500).nullish(),
  })
  .strict();
export type LoyaltyDoc = z.infer<typeof loyaltyDocSchema>;

export function parseDoc(body: unknown): LoyaltyDoc {
  const r = loyaltyDocSchema.safeParse(body);
  if (!r.success) throw new LoyaltyPlanError(400, issueText(r.error, body));
  // The checks across levels (conditions needed above a level that has some)
  const whole = loyaltyRulesSchema.safeParse(rulesOf(r.data));
  if (!whole.success) throw new LoyaltyPlanError(400, issueText(whole.error, body));
  return r.data;
}

/** "Silver: needs a condition…" instead of "levels.1.enter" */
function issueText(e: z.ZodError, body: unknown): string {
  const i = e.issues[0];
  if (!i) return 'Invalid input';
  const at = i.path[0] === 'levels' && typeof i.path[1] === 'number' ? i.path[1] : null;
  const levels = (body as { levels?: { name?: unknown }[] } | null)?.levels;
  const name = at != null && Array.isArray(levels) ? levels[at]?.name : null;
  return at != null ? `${name ? String(name) : `Level ${at + 1}`}: ${i.message}` : i.message;
}

export const rulesOf = (d: LoyaltyDoc): LoyaltyRules => ({
  period: d.period,
  window: d.window,
  grace: d.grace,
  down: d.down,
  placement: d.placement,
  passedBonuses: d.passedBonuses,
  bonusHoldDays: d.bonusHoldDays,
  planForExisting: d.planForExisting,
  planOverOwn: d.planOverOwn,
  levels: d.levels.map((l) => ({ id: l.id, enter: l.enter, keep: l.keep, rewards: l.rewards })),
});

/** What the database has to confirm: KPIs, commission plans, partners, groups and countries. */
export async function checkDoc(d: LoyaltyDoc, brandId: string) {
  const rules = rulesOf(d);
  const keys = loyaltyKpis(rules);
  const unknown = (await unknownPlanKpis(prisma, keys, brandId))[0];
  if (unknown) throw new LoyaltyPlanError(400, `There is no KPI “${unknown}”`);
  const { rows } = await activeFormulaKpis(prisma, brandId);
  const own = keys.find((k) => usesCommissionKpis(k, rows));
  if (own)
    throw new LoyaltyPlanError(
      400,
      `A level cannot depend on commission (“${own}”): the level’s own rewards would move it. Use sales, revenue or sign-ups.`,
    );
  const planIds = [...new Set(d.levels.map((l) => l.rewards.planId).filter((x): x is string => !!x))];
  const found = await prisma.commissionPlan.findMany({
    where: { id: { in: planIds }, brandId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (found.length < planIds.length)
    throw new LoyaltyPlanError(400, 'A level gives a commission plan that is archived or gone');
  const [only, not] = [await resolveAffiliates(d.affiliates), await resolveAffiliates(d.excluded)];
  if ('error' in only) throw new LoyaltyPlanError(400, only.error);
  if ('error' in not) throw new LoyaltyPlanError(400, not.error);
  const groups = [...new Set(d.partnerGroupIds)];
  if ((await prisma.partnerGroup.count({ where: { id: { in: groups } } })) < groups.length)
    throw new LoyaltyPlanError(400, 'A partner group in the list no longer exists');
  const countries = d.countries.map((c) => {
    const code = normaliseCountry(c);
    if (!code) throw new LoyaltyPlanError(400, `“${c}” is not a country code`);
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

const person = { select: { id: true, name: true, email: true } } as const;
export const loyaltyInclude = {
  levels: { orderBy: { createdAt: 'asc' } },
  versions: { orderBy: { version: 'asc' }, include: { createdBy: person, decidedBy: person } },
  createdBy: person,
} satisfies Prisma.LoyaltyPlanInclude;
export type LoyaltyPlanRow = Prisma.LoyaltyPlanGetPayload<{ include: typeof loyaltyInclude }>;

export async function findPlan(id: string, brandId: string): Promise<LoyaltyPlanRow> {
  const p = await prisma.loyaltyPlan.findFirst({ where: { id, brandId }, include: loyaltyInclude });
  if (!p) throw new LoyaltyPlanError(404, 'Loyalty plan not found');
  return p;
}

/** In force, planned (approved, for later) and waiting for approval. */
export function versionsOf(p: LoyaltyPlanRow, now: Date) {
  const approved = readVersions(p.versions.filter((v) => v.status === 'APPROVED'));
  const planned = approved.filter((v) => v.effectiveFrom > now).sort((a, b) => b.version - a.version)[0];
  const force = p.status === 'DRAFT' ? null : versionAt(approved, now);
  return {
    inForce: p.versions.find((v) => v.id === force?.id) ?? null,
    planned: p.versions.find((v) => v.id === planned?.id) ?? null,
    waiting: p.versions.find((v) => v.status === 'PENDING') ?? null,
  };
}

export type LoyaltyState = 'DRAFT' | 'WAITING' | 'SCHEDULED' | 'RUNNING' | 'ENDED';
export function stateOf(p: LoyaltyPlanRow, now: Date): LoyaltyState {
  if (p.status === 'DRAFT') return p.versions.some((v) => v.status === 'PENDING') ? 'WAITING' : 'DRAFT';
  if (p.status === 'ENDED' || (p.endsAt && p.endsAt <= now)) return 'ENDED';
  return (p.startsAt as Date) > now ? 'SCHEDULED' : 'RUNNING';
}

const COUNTED = { notIn: ['REJECTED' as const, 'CANCELLED' as const] };

/** Plans as the screens show them, with partners per level and what was paid. */
export async function presentPlans(rows: LoyaltyPlanRow[], now = new Date()) {
  const ids = rows.map((r) => r.id);
  const [counts, paid, people] = await Promise.all([
    prisma.loyaltyStanding.groupBy({
      by: ['planId', 'levelId'],
      where: { planId: { in: ids }, toAt: null },
      _count: { _all: true },
    }),
    prisma.commission.groupBy({
      by: ['loyaltyPlanId', 'kind'],
      where: { loyaltyPlanId: { in: ids }, tierLevel: 0, status: COUNTED },
      _sum: { amountCents: true, reversedCents: true },
    }),
    prisma.affiliate.findMany({
      where: { id: { in: rows.flatMap((r) => [...r.affiliateIds, ...r.excludedAffiliateIds]) } },
      select: { id: true, referralCode: true, user: { select: { name: true } } },
    }),
  ]);
  const who = (list: string[]) =>
    list.flatMap((id) => {
      const a = people.find((x) => x.id === id);
      return a ? [{ id, referralCode: a.referralCode, name: a.user.name }] : [];
    });
  const cents = (id: string, kind: string) => {
    const s = paid.find((x) => x.loyaltyPlanId === id && x.kind === kind)?._sum;
    return (s?.amountCents ?? 0) - (s?.reversedCents ?? 0);
  };
  return rows.map((p) => {
    const v = versionsOf(p, now);
    const shown = (x: LoyaltyPlanRow['versions'][number] | null) =>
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
        rules: readLoyaltyRules(x.rules),
      };
    // What the form edits: the newest rules staff saved that still count
    const editing = v.waiting ?? v.planned ?? v.inForce ?? p.versions.at(-1) ?? null;
    return {
      id: p.id,
      name: p.name,
      names: p.names as Record<string, string>,
      description: p.description,
      descriptions: p.descriptions as Record<string, string>,
      status: p.status,
      state: stateOf(p, now),
      priority: p.priority,
      notify: p.notify,
      startsAt: p.startsAt,
      endsAt: p.endsAt,
      affiliates: who(p.affiliateIds),
      excluded: who(p.excludedAffiliateIds),
      partnerGroupIds: p.partnerGroupIds,
      countries: p.countries,
      levels: p.levels.map((l) => ({
        id: l.id,
        name: l.name,
        names: l.names as Record<string, string>,
        description: l.description,
        descriptions: l.descriptions as Record<string, string>,
        colour: l.colour,
        icon: l.icon,
        archivedAt: l.archivedAt,
        partners: counts.find((c) => c.planId === p.id && c.levelId === l.id)?._count._all ?? 0,
      })),
      partners: counts.filter((c) => c.planId === p.id).reduce((s, c) => s + c._count._all, 0),
      rateCents: cents(p.id, 'LOYALTY'),
      bonusCents: cents(p.id, 'LOYALTY_BONUS'),
      editing: shown(editing),
      inForce: shown(v.inForce),
      planned: shown(v.planned),
      waiting: shown(v.waiting),
      versions: [...p.versions].reverse().map((x) => ({ ...shown(x), rules: undefined })),
      createdBy: p.createdBy,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  });
}
export const presentPlan = async (id: string, brandId: string) =>
  (await presentPlans([await findPlan(id, brandId)]))[0];

// ─── Writing ──────────────────────────────────────────────────────

/** The start of the period after this one: when a change counts unless staff pick another day. */
export const nextPeriod = (now: Date, period: LoyaltyRules['period']): Date => periodOf(now, period).end;

const look = (l: LoyaltyDoc['levels'][number]) => ({
  name: l.name,
  names: l.names,
  description: l.description || null,
  descriptions: l.descriptions,
  colour: l.colour,
  icon: l.icon,
});
const sameRules = (a: unknown, b: unknown) =>
  JSON.stringify(readLoyaltyRules(a)) === JSON.stringify(readLoyaltyRules(b));

/** Creates the levels that are new and returns the rules with their real IDs. */
async function writeLevels(
  tx: Tx,
  plan: { id: string; brandId: string; levels: { id: string }[] },
  d: LoyaltyDoc,
): Promise<LoyaltyRules> {
  const ids = new Map<string, string>();
  const t = Date.now();
  for (const [i, l] of d.levels.entries()) {
    if (plan.levels.some((x) => x.id === l.id)) {
      await tx.loyaltyLevel.update({ where: { id: l.id }, data: look(l) });
      ids.set(l.id, l.id);
    } else {
      const made = await tx.loyaltyLevel.create({
        data: { planId: plan.id, brandId: plan.brandId, ...look(l), createdAt: new Date(t + i) },
      });
      ids.set(l.id, made.id);
    }
  }
  const rules = rulesOf(d);
  return { ...rules, levels: rules.levels.map((l) => ({ ...l, id: ids.get(l.id) as string })) };
}

/** Levels the newest rules no longer have are marked as taken out, from when they were. */
async function markTakenOut(tx: Tx, planId: string) {
  const versions = await tx.loyaltyPlanVersion.findMany({
    where: { planId, status: { not: 'REJECTED' } },
    orderBy: { version: 'desc' },
    take: 1,
  });
  const v = versions[0];
  const keep = (readLoyaltyRules(v?.rules)?.levels ?? []).map((l) => l.id);
  await tx.loyaltyLevel.updateMany({ where: { planId, id: { in: keep } }, data: { archivedAt: null } });
  await tx.loyaltyLevel.updateMany({
    where: { planId, id: { notIn: keep }, archivedAt: null },
    data: { archivedAt: v?.effectiveFrom ?? new Date() },
  });
}

export interface SaveResult {
  id: string;
  /** What happened to the rules */
  rules: 'unchanged' | 'saved' | 'planned' | 'waiting';
  effectiveFrom: Date | null;
  changed: Record<string, { from: unknown; to: unknown }>;
}

export async function createPlan(a: {
  brandId: string;
  by: string | null;
  name?: string;
  /** Copy this plan (its levels, rules and who takes part) instead of the example */
  copyOf?: string | null;
}): Promise<string> {
  const now = new Date();
  const source = a.copyOf ? await findPlan(a.copyOf, a.brandId) : null;
  const v = source && (versionsOf(source, now).inForce ?? source.versions.at(-1));
  const from = source && readLoyaltyRules(v?.rules);
  return prisma.$transaction(async (tx) => {
    const plan = await tx.loyaltyPlan.create({
      data: {
        brandId: a.brandId,
        name: a.name ?? (source ? `${source.name} (copy)`.slice(0, 80) : 'Partner levels'),
        createdById: a.by,
        ...(source && {
          names: source.names as Prisma.InputJsonObject,
          description: source.description,
          descriptions: source.descriptions as Prisma.InputJsonObject,
          priority: source.priority,
          notify: source.notify,
          affiliateIds: source.affiliateIds,
          excludedAffiliateIds: source.excludedAffiliateIds,
          partnerGroupIds: source.partnerGroupIds,
          countries: source.countries,
        }),
      },
    });
    const looks =
      source && from
        ? from.levels.flatMap((l) => source.levels.filter((x) => x.id === l.id))
        : EXAMPLE_LEVELS.map((l) => ({
            ...l,
            names: {},
            description: null,
            descriptions: {},
          }));
    const ids: string[] = [];
    for (const [i, l] of looks.entries())
      ids.push(
        (
          await tx.loyaltyLevel.create({
            data: {
              planId: plan.id,
              brandId: a.brandId,
              name: l.name,
              names: l.names as Prisma.InputJsonObject,
              description: l.description,
              descriptions: l.descriptions as Prisma.InputJsonObject,
              colour: l.colour,
              icon: l.icon,
              createdAt: new Date(now.getTime() + i),
            },
          })
        ).id,
      );
    const rules = from
      ? { ...from, levels: from.levels.map((l, i) => ({ ...l, id: ids[i] as string })) }
      : exampleRules(ids as [string, string, string]);
    await tx.loyaltyPlanVersion.create({
      data: {
        planId: plan.id,
        brandId: a.brandId,
        version: 1,
        effectiveFrom: now,
        rules: rules as unknown as Prisma.InputJsonObject,
        createdById: a.by,
      },
    });
    return plan.id;
  });
}

export async function savePlan(a: {
  id: string;
  brandId: string;
  doc: LoyaltyDoc;
  by: string | null;
}): Promise<SaveResult> {
  const { doc } = a;
  const audience = await checkDoc(doc, a.brandId);
  const second = await approvalRequired();
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM loyalty_plans WHERE id = ${a.id} FOR NO KEY UPDATE`;
      const plan = await tx.loyaltyPlan.findFirst({
        where: { id: a.id, brandId: a.brandId },
        include: loyaltyInclude,
      });
      if (!plan) throw new LoyaltyPlanError(404, 'Loyalty plan not found');
      const now = new Date();
      const state = stateOf(plan, now);
      if (state === 'ENDED') throw new LoyaltyPlanError(409, 'The plan has ended. Copy it to use it again.');
      if (state === 'WAITING')
        throw new LoyaltyPlanError(409, 'The plan waits for approval. Withdraw the request to change it.');
      const v = versionsOf(plan, now);
      const base = v.waiting ?? v.planned ?? v.inForce ?? plan.versions.at(-1);
      if (!base) throw new LoyaltyPlanError(409, 'The plan has no rules');
      if (doc.levels.some((l) => !l.id.startsWith('new-') && !plan.levels.some((x) => x.id === l.id)))
        throw new LoyaltyPlanError(400, 'A level in the form does not belong to this plan');

      const fields = {
        name: doc.name,
        names: doc.names,
        description: doc.description || null,
        descriptions: doc.descriptions,
        priority: doc.priority,
        notify: doc.notify,
        ...audience,
      };
      const changed: SaveResult['changed'] = {};
      for (const [k, to] of Object.entries(fields)) {
        const from = plan[k as keyof typeof fields];
        if (JSON.stringify(from) !== JSON.stringify(to)) changed[k] = { from, to };
      }
      for (const l of doc.levels) {
        const was = plan.levels.find((x) => x.id === l.id);
        const now_ = look(l);
        for (const [k, to] of Object.entries(now_)) {
          const from = was?.[k as keyof typeof now_];
          if (was && JSON.stringify(from) !== JSON.stringify(to)) changed[`${was.name}: ${k}`] = { from, to };
        }
      }
      await tx.loyaltyPlan.update({ where: { id: plan.id }, data: fields });
      const rules = await writeLevels(tx, plan, doc);
      const json = rules as unknown as Prisma.InputJsonObject;

      if (sameRules(base.rules, rules))
        return { id: plan.id, rules: 'unchanged' as const, effectiveFrom: null, changed };
      changed.rules = { from: base.rules, to: rules };

      if (state === 'DRAFT' || (state === 'SCHEDULED' && !second)) {
        // Nothing was earned under them yet
        await tx.loyaltyPlanVersion.update({
          where: { id: base.id },
          data: { rules: json, note: doc.note || base.note, createdById: a.by },
        });
        if (state === 'DRAFT')
          await tx.loyaltyLevel.deleteMany({
            where: { planId: plan.id, id: { notIn: rules.levels.map((l) => l.id) } },
          });
        else await markTakenOut(tx, plan.id);
        return { id: plan.id, rules: 'saved' as const, effectiveFrom: null, changed };
      }

      if (v.waiting)
        throw new LoyaltyPlanError(
          409,
          'A change to this plan already waits for approval. Withdraw it first, or wait for the decision.',
        );
      const start = plan.startsAt as Date;
      const asked = doc.effectiveFrom ?? nextPeriod(now, rules.period);
      // A minute or two in the past is "now"; anything earlier would change what was earned
      if (asked.getTime() < now.getTime() - 5 * 60_000)
        throw new LoyaltyPlanError(400, 'A change can count from now or later, not from a day in the past');
      const effectiveFrom = new Date(Math.max(asked.getTime(), now.getTime(), start.getTime()));
      await tx.loyaltyPlanVersion.create({
        data: {
          planId: plan.id,
          brandId: plan.brandId,
          version: (plan.versions.at(-1)?.version ?? 0) + 1,
          effectiveFrom,
          rules: json,
          note: doc.note || null,
          status: second ? 'PENDING' : 'APPROVED',
          createdById: a.by,
        },
      });
      if (!second) await replacePlanned(tx, plan.id, v.planned?.id ?? null);
      await markTakenOut(tx, plan.id);
      return {
        id: plan.id,
        rules: second ? ('waiting' as const) : ('planned' as const),
        effectiveFrom,
        changed,
      };
    },
    { timeout: 30_000 },
  );
}

/** A newer change takes the place of the one that was planned. */
async function replacePlanned(tx: Tx, planId: string, versionId: string | null) {
  if (!versionId) return;
  await tx.loyaltyPlanVersion.updateMany({
    where: { id: versionId, planId, effectiveFrom: { gt: new Date() } },
    data: { status: 'REJECTED', decidedAt: new Date() },
  });
}

/** Decides and places partners at once, so staff see the plan working; the worker does the rest. */
export const settleNow = (planId: string, brandId: string) =>
  settleLoyalty(prisma, { planId, brandId, notify: queueLoyaltyNotice });

export async function startPlan(a: {
  id: string;
  brandId: string;
  at: Date | null;
  by: string | null;
}): Promise<'started' | 'scheduled' | 'waiting'> {
  const plan = await findPlan(a.id, a.brandId);
  const now = new Date();
  if (stateOf(plan, now) !== 'DRAFT') throw new LoyaltyPlanError(409, 'Only a draft can be started');
  const version = plan.versions.at(-1);
  if (!version || !readLoyaltyRules(version.rules)) throw new LoyaltyPlanError(409, 'The plan has no rules');
  if (a.at && a.at.getTime() < now.getTime() - 5 * 60_000)
    throw new LoyaltyPlanError(400, 'A plan can start now or later, not on a day in the past');
  const startsAt = a.at && a.at > now ? a.at : now;
  const second = await approvalRequired();
  await prisma.$transaction([
    prisma.loyaltyPlan.update({
      where: { id: plan.id },
      data: { startsAt, ...(!second && { status: 'ACTIVE' }) },
    }),
    prisma.loyaltyPlanVersion.update({
      where: { id: version.id },
      data: {
        effectiveFrom: startsAt,
        createdById: a.by,
        status: second ? 'PENDING' : 'APPROVED',
      },
    }),
  ]);
  if (second) return 'waiting';
  if (startsAt > now) return 'scheduled';
  await settleNow(plan.id, a.brandId);
  return 'started';
}

/** Ends a plan now or on a day, or (at null) lets it run on. */
export async function endPlan(a: { id: string; brandId: string; at: Date | 'now' | null }): Promise<void> {
  const plan = await findPlan(a.id, a.brandId);
  const now = new Date();
  const state = stateOf(plan, now);
  if (state === 'SCHEDULED' && a.at === 'now') {
    // Not started yet: back to a draft
    await prisma.loyaltyPlan.update({ where: { id: plan.id }, data: { status: 'DRAFT', startsAt: null } });
    return;
  }
  if (state !== 'RUNNING' && state !== 'SCHEDULED')
    throw new LoyaltyPlanError(409, 'Only a running plan can end');
  const endsAt = a.at === 'now' ? now : a.at;
  if (endsAt && (endsAt.getTime() < now.getTime() - 5 * 60_000 || endsAt <= (plan.startsAt as Date)))
    throw new LoyaltyPlanError(400, 'A plan can end now or later, after it started');
  await prisma.loyaltyPlan.update({ where: { id: plan.id }, data: { endsAt } });
  if (a.at === 'now') await settleNow(plan.id, a.brandId);
}

export async function deletePlan(id: string, brandId: string): Promise<LoyaltyPlanRow> {
  const plan = await findPlan(id, brandId);
  if (plan.status !== 'DRAFT' || (await prisma.loyaltyStanding.count({ where: { planId: id } })))
    throw new LoyaltyPlanError(409, 'Partners have been in this plan: end it instead, its history stays');
  await prisma.loyaltyPlan.delete({ where: { id } });
  return plan;
}

/**
 * A second person approves or rejects what waits (a start or a change); the person who asked, or
 * anyone who manages plans for a change already approved, can withdraw it before it counts.
 */
export async function decideVersion(a: {
  planId: string;
  versionId: string;
  brandId: string;
  action: 'approve' | 'reject' | 'withdraw';
  by: string | null;
  note?: string | null;
}): Promise<{ start: boolean; effectiveFrom: Date }> {
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM loyalty_plans WHERE id = ${a.planId} FOR NO KEY UPDATE`;
    const plan = await tx.loyaltyPlan.findFirst({
      where: { id: a.planId, brandId: a.brandId },
      include: loyaltyInclude,
    });
    const version = plan?.versions.find((v) => v.id === a.versionId);
    if (!plan || !version) throw new LoyaltyPlanError(404, 'Not found');
    const start = plan.status === 'DRAFT';
    const { planned } = versionsOf(plan, now);
    if (a.action === 'withdraw') {
      const waiting = version.status === 'PENDING';
      if (!waiting && version.id !== planned?.id)
        throw new LoyaltyPlanError(409, 'Only a change that does not count yet can be withdrawn');
      if (!waiting && version.version === 1)
        throw new LoyaltyPlanError(409, 'End the plan instead: these are its first rules');
      if (start) {
        // The start itself: the plan is a draft again, with the same rules
        await tx.loyaltyPlan.update({ where: { id: plan.id }, data: { startsAt: null } });
        await tx.loyaltyPlanVersion.update({ where: { id: version.id }, data: { status: 'APPROVED' } });
      } else {
        await tx.loyaltyPlanVersion.update({
          where: { id: version.id },
          data: { status: 'REJECTED', decidedById: a.by, decidedAt: now },
        });
        await markTakenOut(tx, plan.id);
      }
      return { start, effectiveFrom: version.effectiveFrom };
    }
    if (version.status !== 'PENDING') throw new LoyaltyPlanError(409, 'This was decided already');
    if (a.by && version.createdById === a.by)
      throw new LoyaltyPlanError(403, 'You asked for this, so someone else has to approve or reject it');
    if (a.action === 'reject') {
      await tx.loyaltyPlanVersion.update({
        where: { id: version.id },
        data: start
          ? { status: 'APPROVED', note: a.note || version.note }
          : { status: 'REJECTED', decidedById: a.by, decidedAt: now, note: a.note || version.note },
      });
      if (start) await tx.loyaltyPlan.update({ where: { id: plan.id }, data: { startsAt: null } });
      else await markTakenOut(tx, plan.id);
      return { start, effectiveFrom: version.effectiveFrom };
    }
    // Approved after its day: it counts from now
    const effectiveFrom = version.effectiveFrom > now ? version.effectiveFrom : now;
    await tx.loyaltyPlanVersion.update({
      where: { id: version.id },
      data: { status: 'APPROVED', effectiveFrom, decidedById: a.by, decidedAt: now },
    });
    if (start)
      await tx.loyaltyPlan.update({
        where: { id: plan.id },
        data: { status: 'ACTIVE', startsAt: effectiveFrom },
      });
    else await replacePlanned(tx, plan.id, planned?.id ?? null);
    return { start, effectiveFrom };
  });
  if (a.action === 'approve' && result.start && result.effectiveFrom <= now)
    await settleNow(a.planId, a.brandId);
  return result;
}

// ─── For the routes ───────────────────────────────────────────────

export function loyaltyErrorResponse(e: unknown) {
  if (e instanceof LoyaltyPlanError || e instanceof LoyaltyError)
    return NextResponse.json({ error: e.message }, { status: e.status });
  throw e;
}

/**
 * Where one partner stands, for the portal and the partner's page in the back office: the level,
 * what each level needs and gives, the results so far, and what was paid. Names and texts come
 * with their translations; the screen picks the language.
 */
export async function partnerLoyalty(affiliateId: string, brandId: string, at = new Date()) {
  const s = await loyaltyStatus(prisma, { affiliateId, at });
  if (!s) return null;
  const planIds = [...s.rules.levels, ...(s.nextVersion?.rules.levels ?? [])]
    .map((l) => l.rewards.planId)
    .filter((x): x is string => !!x);
  const [catalogue, brand, commissionPlans, paid, stays] = await Promise.all([
    kpiCatalogue(prisma, brandId),
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { baseCurrency: true } }),
    prisma.commissionPlan.findMany({
      where: { id: { in: planIds }, status: 'ACTIVE' },
      select: { id: true, name: true },
    }),
    prisma.commission.groupBy({
      by: ['kind'],
      where: { affiliateId, loyaltyPlanId: s.plan.id, tierLevel: 0, status: COUNTED },
      _sum: { amountCents: true, reversedCents: true },
    }),
    prisma.loyaltyStanding.findMany({
      where: { affiliateId, planId: s.plan.id },
      orderBy: [{ fromAt: 'asc' }, { createdAt: 'asc' }],
      select: { levelId: true, fromAt: true },
    }),
  ]);
  const look = (id: string | null) => {
    const l = s.plan.levels.find((x) => x.id === id);
    return (
      l && {
        id: l.id,
        name: l.name,
        names: l.names as Record<string, string>,
        description: l.description,
        descriptions: l.descriptions as Record<string, string>,
        colour: l.colour,
        icon: l.icon,
      }
    );
  };
  const conditions = (c: LoyaltyConditions) => ({
    match: c.match,
    rules: progressOf(c, s.values).map((r) => {
      const k = catalogue.find((x) => x.key === r.kpi);
      return { ...r, label: k?.label ?? r.kpi, kind: k?.kind ?? ('number' as const) };
    }),
  });
  const levels = (rules: LoyaltyRules) =>
    rules.levels.map((l) => ({
      ...(look(l.id) ?? {
        id: l.id,
        name: '',
        names: {},
        description: null,
        descriptions: {},
        colour: '#76818F',
        icon: 'medal',
      }),
      enter: conditions(l.enter),
      keep: l.keep && conditions(l.keep),
      rewards: {
        ...l.rewards,
        planId: undefined,
        planName: commissionPlans.find((p) => p.id === l.rewards.planId)?.name ?? null,
      },
    }));
  const cents = (kind: string) => {
    const x = paid.find((p) => p.kind === kind)?._sum;
    return (x?.amountCents ?? 0) - (x?.reversedCents ?? 0);
  };
  // Steps between levels only: a fix or a correction that kept the level is not one
  const steps = stays.filter((x, i) => i === 0 || x.levelId !== stays[i - 1]?.levelId);
  return {
    planId: s.plan.id,
    currency: brand.baseCurrency,
    name: s.plan.name,
    names: s.plan.names as Record<string, string>,
    description: s.plan.description,
    descriptions: s.plan.descriptions as Record<string, string>,
    endsAt: s.plan.endsAt,
    period: { key: s.period.key, start: s.period.start, end: s.period.end, kind: s.rules.period },
    window: s.rules.window,
    grace: s.rules.grace,
    missed: s.missed,
    level: s.level,
    since: s.since,
    fixed: s.fixed,
    fixedUntil: s.fixed ? s.fixedUntil : null,
    ifEndedNow: s.ifEndedNow,
    levels: levels(s.rules),
    upcoming: s.nextVersion && {
      from: s.nextVersion.effectiveFrom,
      levels: levels(s.nextVersion.rules),
    },
    rateCents: cents('LOYALTY'),
    bonusCents: cents('LOYALTY_BONUS'),
    history: steps
      .reverse()
      .slice(0, 12)
      .map((x) => ({ at: x.fromAt, level: look(x.levelId) ?? null })),
  };
}
export type PartnerLoyalty = NonNullable<Awaited<ReturnType<typeof partnerLoyalty>>>;
