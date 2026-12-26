/**
 * The KPI dictionary for the admin and the report engine (SPEC COM-16). The built-in KPIs are the
 * report measures; staff add formula KPIs over them. A change is checked against the whole set,
 * so a formula can never use an unknown KPI or itself, and a KPI in use cannot be archived.
 */
import type { PrismaClient } from '@fb/db';
import { planConditionKpis, readCompetitionRules, readLoyaltyRules } from '@fb/engine';
import { competitionKpis } from '@fb/shared/competitions';
import {
  BUILTIN_KPI_KEYS,
  BUILTIN_KPIS,
  type CheckedKpis,
  checkFormulaKpis,
  KPI_KEY_PATTERN,
  type KpiInfo,
  type KpiKind,
  MAX_FORMULA_LENGTH,
} from '@fb/shared/kpi';
import { loyaltyKpis } from '@fb/shared/loyalty';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';

type Db = PrismaClient;

export const KIND_TO_DB = { count: 'COUNT', money: 'MONEY', rate: 'RATE', number: 'NUMBER' } as const;
const KIND_FROM_DB: Record<string, KpiKind> = {
  COUNT: 'count',
  MONEY: 'money',
  RATE: 'rate',
  NUMBER: 'number',
};

const fields = {
  label: z.string().trim().min(2, 'Enter a name').max(80),
  description: z.string().trim().max(500).nullish(),
  kind: z.enum(['count', 'money', 'rate', 'number']),
  formula: z.string().trim().min(1, 'Enter a formula').max(MAX_FORMULA_LENGTH),
  partner: z.boolean(),
};

export const kpiCreateSchema = z
  .object({
    key: z
      .string()
      .trim()
      .regex(
        KPI_KEY_PATTERN,
        'The key starts with a small letter, then letters and digits (2–40), e.g. netAfterPayouts',
      ),
    ...fields,
    partner: fields.partner.default(false),
  })
  .strict();

export const kpiUpdateSchema = z
  .object({
    label: fields.label.optional(),
    description: fields.description,
    kind: fields.kind.optional(),
    formula: fields.formula.optional(),
    partner: fields.partner.optional(),
    status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  })
  .strict();

export const kpiPreviewSchema = z
  .object({
    formula: z.string().max(MAX_FORMULA_LENGTH),
    /** The KPI being edited (its own key may not appear in the formula) */
    key: z.string().max(40).optional(),
  })
  .strict();

type Row = Awaited<ReturnType<Db['kpiDefinition']['findMany']>>[number];

export interface FormulaKpiInfo extends KpiInfo {
  id: string;
  description: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  updatedAt: Date;
  /** What is wrong with it, if anything (e.g. a KPI it uses was archived) */
  problem: string | null;
}

export function presentKpi(r: Row, problem: string | null = null): FormulaKpiInfo {
  return {
    id: r.id,
    key: r.key,
    label: r.label,
    description: r.description,
    help: r.description ?? `= ${r.formula}`,
    kind: KIND_FROM_DB[r.kind] ?? 'number',
    partner: r.partner,
    source: 'formula',
    formula: r.formula,
    status: r.status,
    updatedAt: r.updatedAt,
    problem,
  };
}

/** The brand's active formula KPIs, checked together. */
export async function activeFormulaKpis(
  db: Db,
  brandId = brandNow(),
): Promise<{ rows: Row[]; checked: CheckedKpis }> {
  const rows = await db.kpiDefinition.findMany({
    where: { brandId, status: 'ACTIVE' },
    orderBy: { key: 'asc' },
  });
  return { rows, checked: checkFormulaKpis(rows) };
}

/**
 * What a change would break: the formula KPIs as they would be after it, checked together.
 * Returns the first problem, naming the KPI, or null.
 */
export function problemAfter(
  current: readonly { key: string; formula: string }[],
  change: { key: string; formula: string | null },
): string | null {
  const before = checkFormulaKpis(current);
  const next = current.filter((d) => d.key !== change.key);
  if (change.formula != null) next.push({ key: change.key, formula: change.formula });
  const after = checkFormulaKpis(next);
  if (change.formula != null && after.errors[change.key]) return after.errors[change.key] as string;
  // Others that worked before and would not after
  for (const [key, error] of Object.entries(after.errors)) {
    if (key !== change.key && !before.errors[key]) return `${key} would stop working: ${error}`;
  }
  return null;
}

/** Plans (conditions, tiers) and running bounties that use this KPI. */
export async function plansUsingKpi(db: Db, key: string, brandId = brandNow()): Promise<string[]> {
  const [plans, bounties, loyalty, competitions] = await Promise.all([
    db.commissionPlan.findMany({
      where: { brandId, status: 'ACTIVE' },
      select: { name: true, qualification: true, tiers: true },
    }),
    db.promotion.findMany({
      where: { brandId, status: 'ACTIVE', kind: 'BOUNTY', kpi: key, endsAt: { gt: new Date() } },
      select: { name: true },
    }),
    db.loyaltyPlan.findMany({
      where: { brandId, status: { not: 'ENDED' } },
      select: { name: true, versions: { where: { status: { not: 'REJECTED' } }, select: { rules: true } } },
    }),
    // A finished one that repeats hands its rules on to the next round
    db.competition.findMany({
      where: {
        brandId,
        OR: [{ status: { in: ['OPEN', 'REVIEW'] } }, { status: 'FINISHED', repeat: { not: 'NONE' } }],
      },
      select: { name: true, rules: true },
    }),
  ]);
  return [
    ...plans
      .filter(
        (p) =>
          planConditionKpis(p.qualification).includes(key) ||
          (p.tiers as { kpi?: string } | null)?.kpi === key,
      )
      .map((p) => p.name),
    ...bounties.map((b) => `bounty ${b.name}`),
    ...loyalty
      .filter((l) =>
        l.versions.some((v) => {
          const rules = readLoyaltyRules(v.rules);
          return rules && loyaltyKpis(rules).includes(key);
        }),
      )
      .map((l) => `loyalty plan ${l.name}`),
    ...new Set(
      competitions
        .filter((c) => {
          const rules = readCompetitionRules(c.rules);
          return rules && competitionKpis(rules).includes(key);
        })
        .map((c) => `competition ${c.name}`),
    ),
  ];
}

/** Every KPI a plan or report can use: built-in, then the active formula KPIs. */
export async function kpiCatalogue(db: Db, brandId = brandNow()): Promise<KpiInfo[]> {
  const { rows, checked } = await activeFormulaKpis(db, brandId);
  return [...BUILTIN_KPIS, ...rows.filter((r) => !checked.errors[r.key]).map((r) => presentKpi(r))];
}

/** Plan rules may only use KPIs that exist (built-in or an active formula KPI). */
export async function unknownPlanKpis(db: Db, keys: string[], brandId = brandNow()): Promise<string[]> {
  const wanted = [...new Set(keys)].filter((k) => !BUILTIN_KPI_KEYS.has(k));
  if (!wanted.length) return [];
  const found = await db.kpiDefinition.findMany({
    where: { brandId, status: 'ACTIVE', key: { in: wanted } },
    select: { key: true },
  });
  const have = new Set(found.map((f) => f.key));
  return wanted.filter((k) => !have.has(k));
}
