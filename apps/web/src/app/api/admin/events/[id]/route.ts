/** One event with its stored payload (personal data already removed at ingest). */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'events.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const { id } = await params;
  const event = await prisma.platformEvent.findUnique({
    where: { id },
    include: {
      connector: { select: { name: true } },
      product: { select: { name: true } },
      trader: {
        select: { id: true, platform: true, externalId: true, affiliateId: true, attributionMethod: true },
      },
    },
  });
  if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 });
  return NextResponse.json({ event });
}
