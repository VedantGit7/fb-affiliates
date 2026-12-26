/**
 * Instrument groups for IB conditions (SPEC IB-3): named sets of symbols, e.g. "Majors".
 * GET plans.view; POST plans.manage (audited).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { badRequest, instrumentGroupSchema } from '@/lib/ib-plans';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const [groups, symbols] = await Promise.all([
    prisma.instrumentGroup.findMany({ where: { brandId: brandNow() }, orderBy: { name: 'asc' } }),
    // The symbols traded so far, to pick from
    prisma.trade.groupBy({
      by: ['symbol'],
      where: { brandId: brandNow() },
      orderBy: { symbol: 'asc' },
      take: 500,
    }),
  ]);
  return NextResponse.json({ groups, tradedSymbols: symbols.map((s) => s.symbol) });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const parsed = instrumentGroupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const g = parsed.data;
  const taken = await prisma.instrumentGroup.findFirst({
    where: { brandId: brandNow(), name: { equals: g.name, mode: 'insensitive' } },
    select: { id: true },
  });
  if (taken) return NextResponse.json({ error: 'A group with that name already exists' }, { status: 409 });
  const group = await prisma.instrumentGroup.create({ data: { brandId: brandNow(), ...g } });
  const staff = staffContext(request);
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'instrument_group.create',
    objectType: 'instrument_group',
    objectId: group.id,
    payload: g,
  });
  return NextResponse.json({ group }, { status: 201 });
}
