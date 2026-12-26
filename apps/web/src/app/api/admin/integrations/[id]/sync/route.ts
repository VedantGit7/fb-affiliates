/** "Sync now": queues a run; the connector worker picks it up within its tick (SPEC MTR-3). */
import { queueSyncRun } from '@fb/ingest';
import { findPlatform } from '@fb/platforms';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z.object({ kind: z.enum(['INCREMENTAL', 'FULL']).default('INCREMENTAL') });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const { id } = await params;
  const connector = await prisma.connector.findUnique({ where: { id } });
  if (!connector) return NextResponse.json({ error: 'Connector not found' }, { status: 404 });
  if (!findPlatform(connector.platform)?.createSync) {
    return NextResponse.json(
      { error: 'This platform pushes its events; it has nothing to sync' },
      { status: 400 },
    );
  }
  if (connector.status === 'DISABLED' || connector.status === 'PAUSED') {
    return NextResponse.json(
      { error: `The connector is ${connector.status.toLowerCase()}` },
      { status: 409 },
    );
  }
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: 'kind must be INCREMENTAL or FULL' }, { status: 400 });
  const run = await queueSyncRun(prisma, id, parsed.data.kind, staff?.userId ?? 'staff');
  if (!run) return NextResponse.json({ error: 'A sync is already queued or running' }, { status: 409 });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'connector.sync',
    objectType: 'connector',
    objectId: id,
    payload: { kind: parsed.data.kind, runId: run.id },
  });
  return NextResponse.json({ run }, { status: 202 });
}
