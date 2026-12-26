/**
 * Scheduled AI summaries (SPEC AI-1): list them with what a new one can use, or add one. Each
 * runs as the staff member who made it (their access at that moment) and goes to the staff
 * chosen for it. Summaries cover the whole programme, so they need access to every partner.
 */
import { AI_LENGTH_LABEL, AI_LENGTHS, AI_TONE_LABEL, AI_TONES } from '@fb/ai';
import { MEASURES } from '@fb/shared/reports';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope, staffPermissions } from '@/lib/access';
import {
  AI_PERIODS,
  aiReports,
  MAX_SUMMARIES,
  periodLabel,
  presentSummary,
  summaryInput,
  summaryProblem,
} from '@/lib/ai-reports';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { staffCaller } from '@/lib/report-http';
import { nextRun } from '@/lib/report-schedules';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'ai.view');
  if (denied) return denied;
  const partial = await requireFullScope(request);
  if (partial) return partial;
  const brandId = currentBrandId(request);
  const caller = await staffCaller(request, null);
  const [summaries, staff] = await Promise.all([
    prisma.aiSummary.findMany({ where: { brandId, archivedAt: null }, orderBy: { createdAt: 'asc' } }),
    prisma.user.findMany({
      where: { brandId, role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true, name: true, email: true, staffRole: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  const recipients = [];
  for (const u of staff) {
    const p = await staffPermissions(u.staffRole);
    if (p.has('ai.view') && p.has('reports.view'))
      recipients.push({ id: u.id, name: u.name, email: u.email });
  }
  const names = new Map(staff.map((u) => [u.id, u.name]));
  return NextResponse.json({
    summaries: summaries.map((s) => ({ ...presentSummary(s), ownerName: names.get(s.ownerId) ?? null })),
    max: MAX_SUMMARIES,
    options: {
      reports: aiReports(caller).map((r) => ({
        key: r.key,
        label: r.label,
        description: r.description,
        measures: r.measures,
      })),
      periods: AI_PERIODS.map((key) => ({ key, label: periodLabel(key) })),
      measures: MEASURES.filter((m) => !('hidden' in m && m.hidden) && !caller.scope.hidden?.has(m.key)).map(
        (m) => ({
          key: m.key,
          label: m.label,
        }),
      ),
      tones: AI_TONES.map((key) => ({ key, label: AI_TONE_LABEL[key] })),
      lengths: AI_LENGTHS.map((key) => ({ key, label: AI_LENGTH_LABEL[key] })),
      recipients,
    },
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'ai.manage');
  if (denied) return denied;
  const partial = await requireFullScope(request);
  if (partial) return partial;
  const parsed = summaryInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json({ error: i?.message ?? 'Invalid summary', field: i?.path[0] }, { status: 400 });
  }
  const brandId = currentBrandId(request);
  const v = parsed.data;
  const problem = await summaryProblem(prisma, brandId, v, await staffCaller(request, null));
  if (problem) return NextResponse.json(problem, { status: 400 });
  if ((await prisma.aiSummary.count({ where: { brandId, archivedAt: null } })) >= MAX_SUMMARIES)
    return NextResponse.json({ error: `You can have up to ${MAX_SUMMARIES} summaries` }, { status: 409 });
  const dayOfPeriod = v.frequency === 'DAILY' ? null : (v.dayOfPeriod ?? null);
  const s = await prisma.aiSummary.create({
    data: {
      brandId,
      ownerId: request.headers.get(USER_ID_HEADER) as string,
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
      isActive: v.isActive ?? true,
      nextRunAt: nextRun({ frequency: v.frequency, dayOfPeriod, hourUtc: v.hourUtc }, new Date()),
    },
  });
  await logAuditAction({
    request,
    action: 'ai.summary.create',
    objectType: 'ai_summary',
    objectId: s.id,
    payload: { after: presentSummary(s) },
  });
  return NextResponse.json({ summary: presentSummary(s) }, { status: 201 });
}
