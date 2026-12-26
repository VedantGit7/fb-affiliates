/**
 * "Sync again from a date" (SPEC MTR-7): a run that reads everything changed on the platform
 * since that date. Events already received are skipped, so it only fills gaps.
 */
import { queueSyncRun } from '@fb/ingest';
import { findPlatform } from '@fb/platforms';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z.object({
  connectorId: z.string().min(1),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
});

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'data.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const from = new Date(`${parsed.data.from}T00:00:00Z`);
  if (Number.isNaN(from.getTime()) || from > new Date())
    return NextResponse.json({ error: 'Pick a date in the past' }, { status: 400 });
  const connector = await prisma.connector.findUnique({ where: { id: parsed.data.connectorId } });
  if (!connector) return NextResponse.json({ error: 'Connector not found' }, { status: 404 });
  if (!findPlatform(connector.platform)?.createSync)
    return NextResponse.json(
      { error: 'This platform pushes its events; it has nothing to sync' },
      { status: 400 },
    );
  if (connector.status === 'DISABLED' || connector.status === 'PAUSED')
    return NextResponse.json(
      { error: `The connector is ${connector.status.toLowerCase()}` },
      { status: 409 },
    );
  const run = await queueSyncRun(prisma, connector.id, 'INCREMENTAL', staff?.userId ?? 'staff', from);
  if (!run) return NextResponse.json({ error: 'A sync is already queued or running' }, { status: 409 });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'connector.resync',
    objectType: 'connector',
    objectId: connector.id,
    payload: { from: parsed.data.from, runId: run.id },
  });
  return NextResponse.json({ run }, { status: 202 });
}
