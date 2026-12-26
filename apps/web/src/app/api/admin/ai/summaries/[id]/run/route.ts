/** "Run now" for a scheduled AI summary (SPEC AI-1): written, checked and sent at once; the schedule stays. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { runSummary } from '@/lib/ai-reports';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'ai.manage');
  if (denied) return denied;
  const partial = await requireFullScope(request);
  if (partial) return partial;
  const s = await prisma.aiSummary.findFirst({
    where: { id: (await params).id, brandId: currentBrandId(request), archivedAt: null },
  });
  if (!s) return NextResponse.json({ error: 'Summary not found' }, { status: 404 });
  const r = await runSummary(prisma, s, {
    manual: true,
    userId: request.headers.get(USER_ID_HEADER) ?? undefined,
  });
  await logAuditAction({
    request,
    action: 'ai.summary.run',
    objectType: 'ai_summary',
    objectId: s.id,
    payload: { status: r.status, reason: r.reason, runId: r.runId },
  });
  return NextResponse.json(r);
}
