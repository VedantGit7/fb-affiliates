/**
 * A partner's questions about their own reports (SPEC AI-2): whether the box is open to them,
 * their recent answers, and asking. The AI picks one of the partner reports of totals they may
 * open; the report runs with their own access, so an answer can only use their own rows.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { askInput } from '@/lib/ai-ask';
import { aiReports, aiSettings, askQuestion, MAX_QUESTIONS_PER_DAY } from '@/lib/ai-reports';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { partnerCaller } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.reports.view' });
  if ('response' in me) return me.response;
  const s = await aiSettings(prisma, me.affiliate.brandId);
  const open = s.enabled && s.partnerQuestions && aiReports(await partnerCaller(me)).length > 0;
  const recent = open
    ? await prisma.aiRun.findMany({
        where: { affiliateId: me.affiliate.id, kind: 'question', status: 'answered' },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, question: true, answer: true, createdAt: true },
      })
    : [];
  return NextResponse.json({ open, recent, max: MAX_QUESTIONS_PER_DAY });
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.reports.view' });
  if ('response' in me) return me.response;
  const parsed = askInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Ask a question', field: 'question' },
      { status: 400 },
    );
  const brandId = me.affiliate.brandId;
  const s = await aiSettings(prisma, brandId);
  if (!s.enabled || !s.partnerQuestions)
    return NextResponse.json({ error: 'Questions to the AI are not open' }, { status: 403 });
  const since = new Date(Date.now() - 86_400_000);
  if (
    (await prisma.aiRun.count({
      where: { affiliateId: me.affiliate.id, kind: 'question', createdAt: { gte: since } },
    })) >= MAX_QUESTIONS_PER_DAY
  )
    return NextResponse.json(
      { error: `You can ask up to ${MAX_QUESTIONS_PER_DAY} questions a day` },
      { status: 429 },
    );
  const answer = await askQuestion(prisma, {
    brandId,
    caller: await partnerCaller(me),
    question: parsed.data.question,
    language: parsed.data.language,
    userId: request.headers.get('x-user-id'),
    affiliateId: me.affiliate.id,
  });
  // Why an answer was held back is for staff (AI reports → History); the portal says it plainly
  return NextResponse.json({ ...answer, reason: null });
}
