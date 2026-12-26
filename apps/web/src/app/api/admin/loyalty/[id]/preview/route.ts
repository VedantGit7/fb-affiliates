/**
 * What the rules in the form would have done and cost over past periods (SPEC GAM-1), next to the
 * rules in force when the plan is running. Nothing is written. Staff who see only some partners
 * get the figures of those.
 */
import { previewLoyalty } from '@fb/engine';
import type { LoyaltyRules } from '@fb/shared/loyalty';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { visibleAffiliateIds } from '@/lib/access';
import { currentBrandId } from '@/lib/current-brand';
import { checkDoc, findPlan, loyaltyErrorResponse, parseDoc, presentPlan, rulesOf } from '@/lib/loyalty';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export const maxDuration = 120;

const schema = z.object({ doc: z.unknown(), periods: z.number().int().min(1).max(12).default(3) }).strict();

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  try {
    const row = await findPlan(id, brandId);
    const doc = parseDoc(parsed.data.doc);
    const audience = await checkDoc(doc, brandId);
    const only = await visibleAffiliateIds(request);
    const plan = await presentPlan(id, brandId);
    const run = (rules: LoyaltyRules, who: typeof audience, priority: number) =>
      previewLoyalty(prisma, {
        brandId,
        planId: id,
        priority,
        rules,
        levelNames: {},
        periods: parsed.data.periods,
        ...(only && { only }),
        ...who,
      });
    const proposed = await run(rulesOf(doc), audience, doc.priority);
    const current = plan?.inForce?.rules ? await run(plan.inForce.rules, row, row.priority) : null;
    const names = (rules: LoyaltyRules) =>
      rules.levels.map((l) => {
        const look = row.levels.find((x) => x.id === l.id);
        return { name: look?.name ?? '', colour: look?.colour ?? '#76818F', icon: look?.icon ?? 'medal' };
      });
    return NextResponse.json({
      proposed: {
        ...proposed,
        levels: doc.levels.map((l) => ({ name: l.name, colour: l.colour, icon: l.icon })),
      },
      current: current && { ...current, levels: names(plan?.inForce?.rules as LoyaltyRules) },
      partial: only !== null,
    });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}
