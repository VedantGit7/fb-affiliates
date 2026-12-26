/**
 * Customer quality rules (SPEC DRM-1). GET lists the brand's rules (fraud.review), with how many
 * sales each holds now; POST makes one (fraud.manage). A sale a rule matches waits out the rule's
 * window before it earns or counts toward tiers; see @fb/engine quality.ts. Audited.
 */
import { QUALITY_HELD_FOR, qualityRuleInput, readQualitySnapshot } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { MAX_QUALITY_RULES, presentQualityRule } from '@/lib/quality';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.review');
  if (denied) return denied;
  const [rules, holds, brand] = await Promise.all([
    prisma.qualityRule.findMany({
      where: { brandId: brandNow() },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.fraudReview.findMany({
      where: { brandId: brandNow(), status: 'PENDING', heldFor: { in: [...QUALITY_HELD_FOR] } },
      select: { rules: true },
    }),
    prisma.brand.findUnique({ where: { id: brandNow() }, select: { baseCurrency: true } }),
  ]);
  const held = new Map<string, number>();
  for (const h of holds)
    for (const r of readQualitySnapshot(h.rules)) held.set(r.id, (held.get(r.id) ?? 0) + 1);
  return NextResponse.json({
    canManage: can(request, 'fraud.manage'),
    currency: brand?.baseCurrency ?? 'USD',
    rules: rules.map((r) => presentQualityRule(r, held.get(r.id) ?? 0)),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = qualityRuleInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { error: issue ? `${issue.path.join('.') || 'rule'}: ${issue.message}` : 'Invalid input' },
      { status: 400 },
    );
  }
  const count = await prisma.qualityRule.count({ where: { brandId: brandNow() } });
  if (count >= MAX_QUALITY_RULES)
    return NextResponse.json({ error: `At most ${MAX_QUALITY_RULES} rules` }, { status: 409 });
  const rule = await prisma.qualityRule.create({
    data: { ...parsed.data, brandId: brandNow(), createdById: staff?.userId ?? null },
  });
  await logAuditAction({
    request,
    action: 'quality_rule.created',
    objectType: 'QUALITY_RULE',
    objectId: rule.id,
    payload: { ...parsed.data },
  });
  return NextResponse.json({ rule: presentQualityRule(rule) }, { status: 201 });
}
