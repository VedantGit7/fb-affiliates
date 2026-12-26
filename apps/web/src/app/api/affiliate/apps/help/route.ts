/** A partner asks the help chatbot (APP-1); it answers from the help texts only. */
import { type NextRequest, NextResponse } from 'next/server';
import { askHelp } from '@/lib/apps';
import { partnerPerson } from '@/lib/apps-person';
import { currentBrandId } from '@/lib/current-brand';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  // Tours, help and the apps list are not partner data; the agreements screen may show them too
  const me = await requireAffiliate(request, { allowAgreementsDue: true });
  if ('response' in me) return me.response;
  const p = await partnerPerson(request, me);
  const { question } = ((await request.json().catch(() => ({}))) ?? {}) as { question?: string };
  const q = String(question ?? '').trim();
  if (q.length < 3 || q.length > 500)
    return NextResponse.json({ error: 'Ask a question of 3 to 500 characters' }, { status: 400 });
  const r = await askHelp(prisma, {
    brandId: currentBrandId(request),
    userId: p.person.userId,
    affiliateId: p.person.affiliateId,
    audience: p.person.viewer.kind,
    locale: p.person.locale,
    question: q,
  });
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status });
}
