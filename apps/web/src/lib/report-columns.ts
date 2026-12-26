/**
 * Column permissions (SPEC REP-5): which measures each audience may see in reports, their rows,
 * exports, scheduled reports and the dashboards. An audience is "partner" (partners and their
 * team) or a staff role. Measures the catalogue never shows partners stay hidden from them
 * whatever is set here; hiding a measure also hides what is worked out from it, and formula KPIs
 * that use it.
 */
import type { PrismaClient } from '@fb/db';
import type { CheckedKpis } from '@fb/shared/kpi';
import { hiddenClosure, MEASURE_KEYS, PARTNER_NEVER } from '@fb/shared/reports';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';

type Db = PrismaClient;

export const PARTNER_AUDIENCE = 'partner';

/** The measures hidden from an audience, with everything worked out from them. */
export async function hiddenFor(db: Db, audience: string, brandId = brandNow()): Promise<Set<string>> {
  const rule = audience
    ? await db.reportColumnRule.findUnique({
        where: { brandId_audience: { brandId, audience } },
        select: { hidden: true },
      })
    : null;
  return hiddenClosure([...(rule?.hidden ?? []), ...(audience === PARTNER_AUDIENCE ? PARTNER_NEVER : [])]);
}

/** What a staff member may not see: their role's rule. */
export async function hiddenForStaff(db: Db, userId: string): Promise<Set<string>> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { staffRole: true, brandId: true } });
  return hiddenFor(db, u?.staffRole ?? '', u?.brandId ?? brandNow());
}

/** Adds the formula KPIs that use a hidden measure (directly or through another KPI). */
export function hideKpis(hidden: Set<string>, checked: CheckedKpis): Set<string> {
  for (const o of checked.order) if (o.refs.some((r) => hidden.has(r))) hidden.add(o.key);
  return hidden;
}

/** Keeps only the entries of an object whose key is not hidden. */
export function withoutHidden<T extends Record<string, unknown>>(values: T, hidden: ReadonlySet<string>): T {
  if (!hidden.size) return values;
  return Object.fromEntries(Object.entries(values).filter(([k]) => !hidden.has(k))) as T;
}

/** Dashboard fields named differently from the measure they show. */
const DASHBOARD_ALIAS: Record<string, string> = { refundsCents: 'refundCents', customers: 'firstPurchases' };

/** A dashboard object without the fields whose measure is hidden (SPEC REP-5 on the dashboards). */
export function hideFields<T extends object>(v: T, hidden: ReadonlySet<string>): T {
  if (!hidden.size) return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !hidden.has(DASHBOARD_ALIAS[k] ?? k))) as T;
}

export const columnRulesInput = z.object({
  rules: z
    .array(
      z.object({
        audience: z.string().trim().min(1).max(64),
        hidden: z.array(z.enum(MEASURE_KEYS as [string, ...string[]])).max(MEASURE_KEYS.length),
      }),
    )
    .min(1)
    .max(100),
});
