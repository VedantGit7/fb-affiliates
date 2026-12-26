/**
 * Tries a formula while staff type it: whether it parses, which KPIs it uses, and its value for
 * the whole programme over the last 30 days (from the report totals).
 */
import { checkFormulaKpis, computeKpis, evaluateFormula, parseFormula } from '@fb/shared/kpi';
import { withDerived } from '@fb/shared/reports';
import { addDays, localDay } from '@fb/shared/time-zone';
import { aggregateTotals, reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { activeFormulaKpis, kpiPreviewSchema, problemAfter } from '@/lib/kpi-dictionary';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const parsed = kpiPreviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid formula' }, { status: 400 });
  const { formula, key } = parsed.data;

  const p = parseFormula(formula);
  if (!p.ok) return NextResponse.json({ ok: false, error: p.error, at: p.at });
  const { rows } = await activeFormulaKpis(prisma);
  const others = rows.filter((r) => r.key !== key);
  const problem = problemAfter(others, { key: key || '__new', formula });
  if (problem) return NextResponse.json({ ok: false, error: problem, refs: p.refs });

  const to = addDays(localDay(new Date(), await reportTimeZone(prisma)), 1);
  const totals = withDerived(await aggregateTotals(prisma, { from: addDays(to, -30), to }));
  const values = computeKpis(totals, checkFormulaKpis(others));
  return NextResponse.json({
    ok: true,
    refs: p.refs,
    value: evaluateFormula(p.ast, (k) => values[k]),
    period: 'the last 30 days, whole programme',
  });
}
