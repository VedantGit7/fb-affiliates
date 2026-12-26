/**
 * Column permissions (SPEC REP-5): which measures partners and each staff role may not see in
 * reports, exports, scheduled reports and dashboards. Programme settings: reading needs
 * settings.view, changing settings.manage (audited).
 */
import { PARTNER_NEVER, VISIBLE_MEASURES } from '@fb/shared/reports';
import { type NextRequest, NextResponse } from 'next/server';
import { staffRolesList } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { columnRulesInput, PARTNER_AUDIENCE } from '@/lib/report-columns';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'settings.view');
  if (denied) return denied;
  const [rules, roles] = await Promise.all([
    prisma.reportColumnRule.findMany({ where: { brandId: brandNow() } }),
    staffRolesList(),
  ]);
  const hidden = new Map(rules.map((r) => [r.audience, r.hidden]));
  return NextResponse.json({
    measures: VISIBLE_MEASURES.map((m) => ({ key: m.key, label: m.label, help: m.help, kind: m.kind })),
    audiences: [
      {
        key: PARTNER_AUDIENCE,
        label: 'Partners',
        never: PARTNER_NEVER,
        hidden: hidden.get(PARTNER_AUDIENCE) ?? [],
      },
      ...roles.map((r) => ({ key: r.key, label: r.label, never: [], hidden: hidden.get(r.key) ?? [] })),
    ],
  });
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = columnRulesInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid columns' },
      { status: 400 },
    );
  const roles = new Set((await staffRolesList()).map((r) => r.key));
  const unknown = parsed.data.rules.find((r) => r.audience !== PARTNER_AUDIENCE && !roles.has(r.audience));
  if (unknown) return NextResponse.json({ error: `Unknown role: ${unknown.audience}` }, { status: 400 });
  const userId = request.headers.get(USER_ID_HEADER);
  const before = await prisma.reportColumnRule.findMany({ where: { brandId: brandNow() } });
  await prisma.$transaction(
    parsed.data.rules.map((r) =>
      prisma.reportColumnRule.upsert({
        where: { brandId_audience: { brandId: brandNow(), audience: r.audience } },
        create: {
          brandId: brandNow(),
          audience: r.audience,
          hidden: [...new Set(r.hidden)],
          updatedById: userId,
        },
        update: { hidden: [...new Set(r.hidden)], updatedById: userId },
      }),
    ),
  );
  await logAuditAction({
    request,
    action: 'report.columns_changed',
    objectType: 'report_columns',
    objectId: brandNow(),
    payload: {
      before: Object.fromEntries(before.map((r) => [r.audience, r.hidden])),
      after: Object.fromEntries(parsed.data.rules.map((r) => [r.audience, r.hidden])),
    },
  });
  return NextResponse.json({ saved: parsed.data.rules.length });
}

export const dynamic = 'force-dynamic';
