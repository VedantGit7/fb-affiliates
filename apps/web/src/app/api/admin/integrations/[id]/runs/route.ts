/** A connector's recent sync runs (SPEC MTR-8). */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const { id } = await params;
  const runs = await prisma.syncRun.findMany({
    where: { connectorId: id },
    orderBy: { startedAt: 'desc' },
    take: 50,
  });
  return NextResponse.json({ runs });
}
