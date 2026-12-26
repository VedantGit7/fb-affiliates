/** Partners' requests to promote offers (NET-3), with their answers; waiting ones first. */
import { answerText, type OfferQuestion } from '@fb/shared/offers';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'network.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const q = request.nextUrl.searchParams;
  const status = STATUSES.find((s) => s === q.get('status'));
  const rows = await prisma.offerApplication.findMany({
    where: {
      ...(status && { status }),
      ...(q.get('offerId') && { offerId: q.get('offerId') as string }),
    },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    take: 300,
    include: {
      offer: { select: { id: true, name: true, joining: true } },
      affiliate: { select: { id: true, referralCode: true, user: { select: { name: true, email: true } } } },
    },
  });
  const pending = await prisma.offerApplication.count({ where: { status: 'PENDING' } });
  return NextResponse.json({
    pending,
    applications: rows.map((a) => {
      // The questions as they were asked, with English texts: [{ key, label, type, options }]
      const asked = (a.asked ?? []) as unknown as (Omit<OfferQuestion, 'label'> & { label: string })[];
      const answers = (a.answers ?? {}) as Record<string, unknown>;
      return {
        id: a.id,
        status: a.status,
        reason: a.reason,
        createdAt: a.createdAt,
        decidedAt: a.decidedAt,
        offer: a.offer,
        partner: {
          id: a.affiliate.id,
          referralCode: a.affiliate.referralCode,
          name: a.affiliate.user.name,
          email: a.affiliate.user.email,
        },
        answers: asked.map((x) => ({
          question: x.label,
          answer: answerText({ ...x, label: { en: x.label } }, answers[x.key]),
        })),
      };
    }),
  });
}
