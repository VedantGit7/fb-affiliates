/**
 * The distribution simulator (LEAD-3): where a lead from a country would go at a moment, and why,
 * with today's counts, and where it would go next if that advertiser turned it down. It reads and
 * decides with the worker's own code; nothing is sent or written.
 */
import { simulateRoute } from '@fb/ingest';
import { normaliseCountry } from '@fb/shared/countries';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { bad, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const input = z
  .object({
    country: z.string().trim().max(60).nullable(),
    at: z.string().datetime({ offset: true, message: 'Give a date and time' }).nullable().optional(),
  })
  .strict();

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const country = parsed.data.country ? normaliseCountry(parsed.data.country) : null;
  if (parsed.data.country && !country) return bad(`Not a country: ${parsed.data.country}`);
  const at = parsed.data.at ? new Date(parsed.data.at) : new Date();
  const r = await simulateRoute(prisma, { distributionId: id, country, at });
  if (!r) return bad('Distribution not found', 404);
  const names = Object.fromEntries(
    r.facts.routes.map((f) => [f.rule.id, { target: f.targetName, advertiser: f.advertiserName }]),
  );
  return NextResponse.json({ at: at.toISOString(), country, steps: r.steps, names });
}
