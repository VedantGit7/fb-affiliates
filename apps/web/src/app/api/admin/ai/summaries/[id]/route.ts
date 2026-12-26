/** One scheduled AI summary (SPEC AI-1): change it, or remove it (kept as archived once it has run). */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { presentSummary, summaryInput, summaryProblem } from '@/lib/ai-reports';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { staffCaller } from '@/lib/report-http';
import { nextRun } from '@/lib/report-schedules';

type Ctx = { params: Promise<{ id: string }> };

async function load(request: NextRequest, id: string) {
  return prisma.aiSummary.findFirst({ where: { id, brandId: currentBrandId(request), archivedAt: null } });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'ai.manage');
  if (denied) return denied;
  const partial = await requireFullScope(request);
  if (partial) return partial;
  const s = await load(request, (await params).id);
  if (!s) return NextResponse.json({ error: 'Summary not found' }, { status: 404 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  // A change is the whole summary with the fields sent replaced, checked like a new one
  const parsed = summaryInput.safeParse({ ...presentSummary(s), ...(body ?? {}) });
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json({ error: i?.message ?? 'Invalid summary', field: i?.path[0] }, { status: 400 });
  }
  const v = parsed.data;
  const problem = await summaryProblem(prisma, s.brandId, v, await staffCaller(request, null));
  if (problem) return NextResponse.json(problem, { status: 400 });
  const dayOfPeriod = v.frequency === 'DAILY' ? null : (v.dayOfPeriod ?? null);
  const timing = v.frequency !== s.frequency || dayOfPeriod !== s.dayOfPeriod || v.hourUtc !== s.hourUtc;
  const resumed = v.isActive !== false && !s.isActive;
  const updated = await prisma.aiSummary.update({
    where: { id: s.id },
    data: {
      name: v.name,
      report: v.report,
      period: v.period,
      country: v.country,
      measures: v.measures,
      tone: v.tone,
      length: v.length,
      instructions: v.instructions,
      recipientIds: v.recipientIds,
      frequency: v.frequency,
      dayOfPeriod,
      hourUtc: v.hourUtc,
      isActive: v.isActive ?? s.isActive,
      ...((timing || resumed) && {
        nextRunAt: nextRun({ frequency: v.frequency, dayOfPeriod, hourUtc: v.hourUtc }, new Date()),
      }),
    },
  });
  const before = presentSummary(s);
  const after = presentSummary(updated);
  const changed = (Object.keys(after) as (keyof typeof after)[]).filter(
    (k) => k !== 'nextRunAt' && JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  );
  if (changed.length)
    await logAuditAction({
      request,
      action: 'ai.summary.update',
      objectType: 'ai_summary',
      objectId: s.id,
      payload: {
        before: Object.fromEntries(changed.map((k) => [k, before[k]])),
        after: Object.fromEntries(changed.map((k) => [k, after[k]])),
      },
    });
  return NextResponse.json({ summary: after });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'ai.manage');
  if (denied) return denied;
  const partial = await requireFullScope(request);
  if (partial) return partial;
  const s = await load(request, (await params).id);
  if (!s) return NextResponse.json({ error: 'Summary not found' }, { status: 404 });
  const ran = await prisma.aiRun.count({ where: { summaryId: s.id } });
  if (ran)
    await prisma.aiSummary.update({ where: { id: s.id }, data: { archivedAt: new Date(), isActive: false } });
  else await prisma.aiSummary.delete({ where: { id: s.id } });
  await logAuditAction({
    request,
    action: ran ? 'ai.summary.archive' : 'ai.summary.delete',
    objectType: 'ai_summary',
    objectId: s.id,
    payload: { before: presentSummary(s) },
  });
  return NextResponse.json({ ok: true, archived: ran > 0 });
}
