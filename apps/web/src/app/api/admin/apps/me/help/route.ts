/** A staff member asks the help chatbot (APP-1); it answers from the help texts for staff only. */
import { type NextRequest, NextResponse } from 'next/server';
import { askHelp } from '@/lib/apps';
import { staffPerson } from '@/lib/apps-person';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const person = await staffPerson(request);
  if (!person) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { question } = ((await request.json().catch(() => ({}))) ?? {}) as { question?: string };
  const q = String(question ?? '').trim();
  if (q.length < 3 || q.length > 500)
    return NextResponse.json({ error: 'Ask a question of 3 to 500 characters' }, { status: 400 });
  const r = await askHelp(prisma, {
    brandId: currentBrandId(request),
    userId: person.userId,
    affiliateId: null,
    audience: 'staff',
    locale: person.locale,
    question: q,
  });
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status });
}
