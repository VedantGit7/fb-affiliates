/**
 * One customer quality rule (SPEC DRM-1): PUT changes it, DELETE removes it (fraud.manage).
 * Sales it already holds keep the rule as it was when they were held. Audited.
 */
import { qualityRuleInput } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { presentQualityRule } from '@/lib/quality';

type Ctx = { params: Promise<{ id: string }> };

async function find(id: string) {
  return prisma.qualityRule.findFirst({ where: { id, brandId: brandNow() } });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const { id } = await params;
  const before = await find(id);
  if (!before) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
  const parsed = qualityRuleInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { error: issue ? `${issue.path.join('.') || 'rule'}: ${issue.message}` : 'Invalid input' },
      { status: 400 },
    );
  }
  const rule = await prisma.qualityRule.update({ where: { id }, data: parsed.data });
  await logAuditAction({
    request,
    action: 'quality_rule.updated',
    objectType: 'QUALITY_RULE',
    objectId: id,
    payload: { before: presentQualityRule(before), after: { ...parsed.data } },
  });
  return NextResponse.json({ rule: presentQualityRule(rule) });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const { id } = await params;
  const before = await find(id);
  if (!before) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
  await prisma.qualityRule.delete({ where: { id } });
  await logAuditAction({
    request,
    action: 'quality_rule.deleted',
    objectType: 'QUALITY_RULE',
    objectId: id,
    payload: { before: presentQualityRule(before) },
  });
  return new NextResponse(null, { status: 204 });
}
