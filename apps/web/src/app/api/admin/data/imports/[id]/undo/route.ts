/** Undo an import (see undoImport in @/lib/imports: it says what it kept and why). */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { undoImport } from '@/lib/imports';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'data.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const { id } = await params;
  const job = await prisma.importJob.findUnique({ where: { id }, select: { status: true } });
  if (!job) return NextResponse.json({ error: 'Import not found' }, { status: 404 });
  if (job.status === 'UNDONE')
    return NextResponse.json({ error: 'This import was already undone' }, { status: 409 });
  const result = await undoImport(id, staff?.userId ?? null);
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'data.import_undo',
    objectType: 'import',
    objectId: id,
    payload: { removed: result.removed, kept: result.kept.length },
  });
  return NextResponse.json({ result });
}
