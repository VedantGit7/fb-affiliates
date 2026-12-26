/**
 * Region groups of countries (SPEC SET-3), e.g. "LATAM". A region can carry a default plan for
 * partners in its countries (after a country's own, before the programme default).
 * GET (plans.view: the plans page lists them as plan targets). POST: settings.manage.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const regionName = z.object({ name: z.string().trim().min(1, 'Name the region').max(60) }).strict();

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const regions = await prisma.region.findMany({
    where: { brandId: brandNow() },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, countries: { select: { country: true } } },
  });
  return NextResponse.json({
    regions: regions.map((r) => ({ id: r.id, name: r.name, countries: r.countries.map((c) => c.country) })),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = regionName.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const taken = await prisma.region.findFirst({
    where: { brandId: brandNow(), name: { equals: parsed.data.name, mode: 'insensitive' } },
    select: { id: true },
  });
  if (taken) return NextResponse.json({ error: 'A region with that name already exists' }, { status: 409 });
  const region = await prisma.region.create({
    data: { brandId: brandNow(), name: parsed.data.name },
    select: { id: true, name: true },
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'region.created',
    objectType: 'SETTINGS',
    objectId: region.id,
    payload: { name: region.name },
  });
  return NextResponse.json({ region }, { status: 201 });
}
