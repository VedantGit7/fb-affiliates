/**
 * A staff member's question about a report (SPEC AI-2). The AI picks one of the reports of totals
 * this person may open and a period; the report runs with their own access (permissions, data
 * scope, hidden columns) and the answer shows the rows it used. Needs ai.ask and reports.view.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { askInput } from '@/lib/ai-ask';
import { aiSettings, askQuestion, MAX_QUESTIONS_PER_DAY } from '@/lib/ai-reports';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { staffCaller } from '@/lib/report-http';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'ai.ask');
  if (denied) return denied;
  const noReports = requirePermission(request, 'reports.view');
  if (noReports) return noReports;
  const parsed = askInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Ask a question', field: 'question' },
      { status: 400 },
    );
  const brandId = currentBrandId(request);
  const s = await aiSettings(prisma, brandId);
  if (!s.enabled) return NextResponse.json({ error: 'AI reports are switched off' }, { status: 409 });
  if (!s.staffQuestions)
    return NextResponse.json({ error: 'Questions to the AI are not open to staff' }, { status: 403 });
  const userId = request.headers.get(USER_ID_HEADER) as string;
  const since = new Date(Date.now() - 86_400_000);
  if (
    (await prisma.aiRun.count({ where: { userId, kind: 'question', createdAt: { gte: since } } })) >=
    MAX_QUESTIONS_PER_DAY
  )
    return NextResponse.json(
      { error: `You can ask up to ${MAX_QUESTIONS_PER_DAY} questions a day` },
      { status: 429 },
    );
  const caller = await staffCaller(request, await visibleAffiliateIds(request));
  return NextResponse.json(
    await askQuestion(prisma, { brandId, caller, question: parsed.data.question, userId }),
  );
}
