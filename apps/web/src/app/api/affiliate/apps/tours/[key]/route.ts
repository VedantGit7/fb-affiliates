/** A partner finished or skipped a guided tour (APP-1); a new version of the tour shows it again. */
import { type NextRequest, NextResponse } from 'next/server';
import { recordTour } from '@/lib/apps';
import { partnerPerson } from '@/lib/apps-person';
import { currentBrandId } from '@/lib/current-brand';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, ctx: { params: Promise<{ key: string }> }) {
  // Tours, help and the apps list are not partner data; the agreements screen may show them too
  const me = await requireAffiliate(request, { allowAgreementsDue: true });
  if ('response' in me) return me.response;
  const p = await partnerPerson(request, me);
  const b = ((await request.json().catch(() => ({}))) ?? {}) as { version?: number; status?: string };
  const status = b.status === 'skipped' ? 'skipped' : 'done';
  const ok = await recordTour(
    prisma,
    currentBrandId(request),
    p.person.userId,
    (await ctx.params).key,
    Number(b.version) || 1,
    status,
  );
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
}
