/**
 * "Process again" for failed events (SPEC MTR-7): after a rate was entered, a product mapped or a
 * purchase arrived, staff send them through the pipeline again. Only FAILED events: they never
 * earned anything, so running them again cannot pay twice.
 */
import { processEvent } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(100) });

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'data.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose up to 100 events' }, { status: 400 });
  const results: { id: string; status: string; error: string | null }[] = [];
  for (const id of parsed.data.ids) {
    // Back to RECEIVED only if still FAILED (two clicks do it once)
    const reset = await prisma.platformEvent.updateMany({
      where: { id, status: 'FAILED' },
      data: { status: 'RECEIVED', error: null, processedAt: null },
    });
    if (!reset.count) {
      results.push({ id, status: 'SKIPPED', error: 'not a failed event' });
      continue;
    }
    try {
      const r = await processEvent(prisma, id);
      results.push({ id, status: r.status, error: r.error });
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).slice(0, 1000);
      await prisma.platformEvent.update({ where: { id }, data: { status: 'FAILED', error } });
      results.push({ id, status: 'FAILED', error });
    }
  }
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'events.reprocess',
    objectType: 'event',
    objectId: parsed.data.ids.length === 1 ? (parsed.data.ids[0] as string) : 'several',
    payload: { ids: parsed.data.ids, results: results.map((r) => r.status) },
  });
  return NextResponse.json({ results });
}
