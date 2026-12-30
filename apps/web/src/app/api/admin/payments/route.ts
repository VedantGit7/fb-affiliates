/**
 * Payments (SPEC FIN-3, FIN-5): the approval list, filtered by cycle, status and affiliate.
 * Payments still in review carry a preview of what approving them would pay. POST approves many
 * at once ("Approve all" in a cycle).
 */
import type { PaymentStatus, Prisma } from '@fb/db';
import { approvePayment, liveAllowed, PaymentError, previewPayment, signOffPayment } from '@fb/engine';
import { payoutProvider } from '@fb/payouts';
import { APPROVAL_STAGES, readApprovalSettings, STAGE_PERMISSION } from '@fb/shared/approval-stages';
import { type NextRequest, NextResponse } from 'next/server';
import { affiliateFilter, inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { SEND_NOW, sendApproved, sendsOnApproval } from '@/lib/auto-send';
import { brandNow } from '@/lib/brand-context';
import {
  approvalOf,
  bulkApproveSchema,
  paymentInclude,
  presentPayment,
  waitingAtStage,
} from '@/lib/payments';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const STATUSES: PaymentStatus[] = [
  'IN_APPROVAL',
  'ON_HOLD',
  'APPROVED',
  'PAID',
  'FAILED',
  'CARRIED',
  'CANCELLED',
];

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const sp = request.nextUrl.searchParams;
  const status = sp.get('status');
  if (status && !STATUSES.includes(status as PaymentStatus))
    return NextResponse.json({ error: 'Unknown status' }, { status: 400 });
  const limit = Math.min(Math.max(Number(sp.get('limit')) || 100, 1), 200);
  const q = sp.get('q')?.trim();
  const base: Prisma.PaymentWhereInput = {
    ...(sp.get('cycleId') && { cycleId: sp.get('cycleId') as string }),
    ...affiliateFilter(await visibleAffiliateIds(request), sp.get('affiliateId')),
    ...(q && {
      OR: [
        { affiliate: { referralCode: { contains: q, mode: 'insensitive' } } },
        { affiliate: { user: { name: { contains: q, mode: 'insensitive' } } } },
        { affiliate: { user: { email: { contains: q, mode: 'insensitive' } } } },
        { reference: { contains: q } },
      ],
    }),
  };
  const stage = sp.get('stage');
  if (stage && stage !== 'finance' && !APPROVAL_STAGES.includes(stage as never))
    return NextResponse.json({ error: 'Unknown stage' }, { status: 400 });
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { approvalSettings: true },
  });
  const settings = readApprovalSettings(brand.approvalSettings);
  const requested = sp.get('requested') === '1';
  const where: Prisma.PaymentWhereInput = {
    AND: [
      base,
      ...(status ? [{ status: status as PaymentStatus }] : []),
      ...(stage ? [waitingAtStage(settings, stage as 'finance')] : []),
      ...(requested ? [{ requestedAt: { not: null } }] : []),
    ],
  };
  const cursor = sp.get('cursor');
  // How many wait at each stage (FIN-3), for the approval tab
  const stageCounts = Object.fromEntries(
    await Promise.all(
      (['risk', 'marketing', 'finance'] as const).map(
        async (st) =>
          [st, await prisma.payment.count({ where: { AND: [base, waitingAtStage(settings, st)] } })] as const,
      ),
    ),
  );
  const [rows, totals] = await Promise.all([
    prisma.payment.findMany({
      where,
      include: paymentInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    }),
    prisma.payment.groupBy({
      by: ['status'],
      where: base,
      _count: { _all: true },
      _sum: { amountBaseCents: true, commissionCents: true },
    }),
  ]);
  const page = rows.slice(0, limit);
  const now = new Date();
  const payments = await Promise.all(
    page.map(async (p) => ({
      ...presentPayment(p),
      approval: approvalOf(settings, p),
      preview:
        p.status === 'IN_APPROVAL' || p.status === 'ON_HOLD' ? await previewPayment(prisma, p, now) : null,
    })),
  );
  // Methods paid through a provider that is switched on (FIN-9): the parts that can be sent
  const routed = await prisma.payoutMethodSetting.findMany({
    where: { brandId: brandNow(), provider: { status: 'ACTIVE' } },
    select: {
      methodKey: true,
      provider: { select: { id: true, name: true, provider: true, environment: true } },
    },
  });
  const routes = Object.fromEntries(
    routed.flatMap((m) => {
      const def = m.provider && payoutProvider(m.provider.provider);
      if (!m.provider || !def || (m.provider.environment === 'LIVE' && !liveAllowed())) return [];
      return [
        [
          m.methodKey,
          {
            id: m.provider.id,
            name: m.provider.name,
            label: def.label,
            environment: m.provider.environment,
            // Empty: any currency
            currencies: [...(def.methods[m.methodKey] ?? [])],
          },
        ],
      ];
    }),
  );
  return NextResponse.json({
    payments,
    routes,
    stageCounts,
    stagesOn: settings.risk.enabled || settings.marketing.enabled,
    // Approving asks first, and whether it also sends for this person (6.69)
    confirmApprove: settings.confirmApprove,
    sendsOnApproval: settings.autoSend && can(request, 'payouts.execute'),
    nextCursor: rows.length > limit ? page[page.length - 1]?.id : null,
    totals: Object.fromEntries(
      totals.map((t) => [
        t.status,
        {
          count: t._count._all,
          amountCents: t._sum.amountBaseCents ?? 0,
          commissionCents: t._sum.commissionCents ?? 0,
        },
      ]),
    ),
  });
}

/** Needs payouts.view, then a sign-off its stage's permission and anything else payouts.approve. */
export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = bulkApproveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Send the payment ids to approve' }, { status: 400 });
  const stage = parsed.data.stage;
  const forbidden = requirePermission(request, stage ? STAGE_PERMISSION[stage] : 'payouts.approve');
  if (forbidden) return forbidden;
  const visible = await visibleAffiliateIds(request);
  if (visible) {
    const owners = await prisma.payment.findMany({
      where: { id: { in: parsed.data.ids } },
      select: { affiliateId: true },
    });
    if (owners.some((p) => !inScope(visible, p.affiliateId)))
      return NextResponse.json({ error: 'One of the payments is not in your data scope' }, { status: 404 });
  }
  const results: {
    id: string;
    status?: string;
    error?: string;
    sent?: Awaited<ReturnType<typeof sendApproved>>;
  }[] = [];
  const sends = !stage && (await sendsOnApproval(request));
  const budget = { left: SEND_NOW };
  for (const id of parsed.data.ids) {
    if (stage) {
      try {
        await signOffPayment(prisma, id, stage, { by: staff?.userId ?? null });
        results.push({ id, status: 'SIGNED_OFF' });
        await logAuditAction({
          request,
          actorId: staff?.userId ?? 'unknown',
          action: 'payment.signoff',
          objectType: 'payment',
          objectId: id,
          payload: { stage, bulk: true },
        });
      } catch (e) {
        if (!(e instanceof PaymentError)) throw e;
        results.push({ id, error: e.message });
      }
      continue;
    }
    try {
      const r = await approvePayment(prisma, id, { by: staff?.userId ?? null });
      await logAuditAction({
        request,
        actorId: staff?.userId ?? 'unknown',
        action: 'payment.approve',
        objectType: 'payment',
        objectId: id,
        payload: { status: r.status, amountCents: r.preview.payableCents, bulk: true },
      });
      const sent = sends ? await sendApproved(request, id, staff?.userId ?? null, budget) : null;
      results.push({ id, status: r.status, ...(sent && { sent }) });
    } catch (e) {
      if (!(e instanceof PaymentError)) throw e;
      results.push({ id, error: e.message });
    }
  }
  return NextResponse.json({ results });
}
