/**
 * A partner's fraud risk (SPEC FRD-2, FRD-4). GET: their score, level and why, trust level, what
 * that means for holds and reviews, and their reviewed sales. PUT (fraud.manage): set the trust
 * level, or lock the risk level (null hands it back to the rules), with a reason; audited.
 * POST (fraud.review): work the score out again now.
 */
import { refreshPartnerRisk } from '@fb/engine';
import {
  fraudSettings,
  holdDaysFor,
  RISK_LEVELS,
  type RiskLevel,
  TRUST_LEVELS,
  type TrustLevel,
} from '@fb/shared/fraud';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function view(id: string, request: Request) {
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: {
      id: true,
      riskScore: true,
      riskLevel: true,
      riskLevelLocked: true,
      riskReasons: true,
      riskUpdatedAt: true,
      trustLevel: true,
      brand: { select: { commissionHoldDays: true, fraudSettings: true } },
    },
  });
  if (!a) return null;
  const settings = fraudSettings(a.brand.fraudSettings);
  const canReview = can(request, 'fraud.review');
  const [grouped, recent] = await Promise.all([
    prisma.fraudReview.groupBy({ by: ['status'], where: { affiliateId: id }, _count: { _all: true } }),
    canReview
      ? prisma.fraudReview.findMany({
          where: { affiliateId: id },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true,
            status: true,
            score: true,
            note: true,
            createdAt: true,
            decidedAt: true,
            event: { select: { type: true, occurredAt: true, netBaseCents: true } },
          },
        })
      : [],
  ]);
  const reviews = { PENDING: 0, APPROVED: 0, REJECTED: 0 };
  for (const g of grouped) reviews[g.status] = g._count._all;
  const partner = { riskLevel: a.riskLevel as RiskLevel, trustLevel: a.trustLevel as TrustLevel };
  return {
    score: a.riskScore,
    level: a.riskLevel,
    locked: a.riskLevelLocked,
    reasons: a.riskReasons,
    updatedAt: a.riskUpdatedAt,
    trustLevel: a.trustLevel,
    threshold: settings.thresholds[partner.trustLevel],
    reviewEverySale: partner.riskLevel === 'HIGH' && settings.reviewAllHighRisk,
    paymentsHeld: partner.riskLevel === 'HIGH' && settings.holdHighRiskPayments,
    // Hold days on top of the plan's (shown for the brand's default hold)
    holdDays: holdDaysFor(a.brand.commissionHoldDays, partner, settings),
    baseHoldDays: a.brand.commissionHoldDays,
    bands: settings.bands,
    reviews,
    recent,
    canManage: can(request, 'fraud.manage'),
    canReview,
  };
}

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const v = await view(id, request);
  return v ? NextResponse.json(v) : NextResponse.json({ error: 'Partner not found' }, { status: 404 });
}

const body = z
  .object({
    trustLevel: z.enum(TRUST_LEVELS as [TrustLevel, ...TrustLevel[]]).optional(),
    /** A level to lock, or null to let the rules set it again */
    riskLevel: z
      .enum(RISK_LEVELS as [RiskLevel, ...RiskLevel[]])
      .nullable()
      .optional(),
    reason: z.string().trim().min(3, 'Give a reason').max(500),
  })
  .strict()
  .refine((b) => b.trustLevel !== undefined || b.riskLevel !== undefined, { message: 'Nothing to change' });

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { trustLevel, riskLevel, reason } = parsed.data;
  const before = await prisma.affiliate.findUnique({
    where: { id },
    select: { trustLevel: true, riskLevel: true, riskLevelLocked: true },
  });
  if (!before) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  await prisma.$transaction(async (tx) => {
    await tx.affiliate.update({
      where: { id },
      data: {
        ...(trustLevel && { trustLevel }),
        ...(riskLevel !== undefined &&
          (riskLevel ? { riskLevel, riskLevelLocked: true } : { riskLevelLocked: false })),
      },
    });
    // Unlocked: the rules set the level again straight away
    if (riskLevel === null) await refreshPartnerRisk(tx, id);
  });
  const after = await prisma.affiliate.findUniqueOrThrow({
    where: { id },
    select: { trustLevel: true, riskLevel: true, riskLevelLocked: true },
  });
  await logAuditAction({
    request,
    actorId: staff?.userId,
    action: 'partner.risk_changed',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: { before, after, reason },
  });
  return NextResponse.json(await view(id, request));
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'fraud.review');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const exists = await prisma.affiliate.count({ where: { id } });
  if (!exists) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  await refreshPartnerRisk(prisma, id);
  return NextResponse.json(await view(id, request));
}
