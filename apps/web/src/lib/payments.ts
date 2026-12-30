/**
 * Payment cycles and payments for the admin and the partner portal (SPEC FIN-1..5, FIN-10).
 * The rules live in @fb/engine (payments.ts); this file validates what staff and partners send,
 * maps engine errors to HTTP answers and shapes rows for the UI.
 */

import type { Prisma } from '@fb/db';
import { agreementsDue, PaymentError } from '@fb/engine';
import {
  APPROVAL_STAGES,
  type ApprovalSettings,
  type ApprovalStage,
  nextStage,
  RISK_LEVELS,
  requiredStages,
} from '@fb/shared/approval-stages';
import { isFiat } from '@fb/shared/currencies';
import { type AffiliatePermission, memberPermissions, ownerPermissions } from '@fb/shared/permissions';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { API_PERMISSIONS_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { countryList } from './country-input';
import { workInBrand } from './current-brand';

/** 404 / 409 / 400 for engine errors; anything else is rethrown. */
export function paymentErrorResponse(e: unknown): NextResponse {
  if (e instanceof PaymentError) {
    const status = e.code === 'not_found' ? 404 : e.code === 'conflict' ? 409 : 400;
    return NextResponse.json({ error: e.message }, { status });
  }
  throw e;
}

const reason = z.string().trim().min(3).max(500);
const cents = z.number().int().min(-100_000_000).max(100_000_000);

/** Approval actions (payouts.approve), FIN-3. */
export const reviewSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve') }).strict(),
  z.object({ action: z.literal('hold'), reason }).strict(),
  z.object({ action: z.literal('release') }).strict(),
  z.object({ action: z.literal('move') }).strict(),
  z.object({ action: z.literal('reject'), reason }).strict(),
  z
    .object({ action: z.literal('adjust'), amountCents: cents.refine((n) => n !== 0, 'not zero'), reason })
    .strict(),
  z.object({ action: z.literal('override'), payableCents: cents.min(0), reason }).strict(),
  // A Risk or Marketing sign-off before finance approval (its own permission)
  z
    .object({
      action: z.literal('signoff'),
      stage: z.enum(APPROVAL_STAGES),
      note: z.string().trim().max(500).optional(),
    })
    .strict(),
]);
export type ReviewAction = z.infer<typeof reviewSchema>;

/** Execution (payouts.execute), FIN-5. */
/** Execution (payouts.execute), FIN-5: the whole payment, or one part of a split payment. */
export const executionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('mark_paid'),
      reference: z.string().trim().max(200).optional(),
      partId: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ action: z.literal('mark_failed'), reason, partId: z.string().min(1).optional() }).strict(),
]);

/** Approve many at once, or sign many off at one stage. */
export const bulkApproveSchema = z
  .object({ ids: z.array(z.string().min(1)).min(1).max(500), stage: z.enum(APPROVAL_STAGES).optional() })
  .strict();

export const createCycleSchema = z.discriminatedUnion('kind', [
  // Close the monthly and weekly cycles that are due now (as the scheduler would)
  z.object({ kind: z.literal('due') }).strict(),
  // An ad hoc cycle: some affiliates (default: every affiliate paid ad hoc), up to a cutoff
  z
    .object({
      kind: z.literal('adhoc'),
      /** Affiliate ids or referral codes */
      affiliates: z.array(z.string().trim().min(1)).min(1).max(1000).optional(),
      cutoff: z.coerce.date().optional(),
    })
    .strict(),
]);

export const frequencySchema = z
  .object({ affiliateId: z.string().min(1), frequency: z.enum(['MONTHLY', 'WEEKLY', 'ADHOC']) })
  .strict();

const feeRuleSchema = z
  .object({
    paidBy: z.enum(['company', 'affiliate']),
    fixedCents: z.number().int().min(0).max(1_000_000).default(0),
    percent: z.number().min(0).max(100).default(0),
  })
  .strict();

const stageSettingSchema = z
  .object({ enabled: z.boolean(), riskLevels: z.array(z.enum(RISK_LEVELS)).max(3) })
  .strict();

const text = (max: number) => z.string().trim().max(max);

/** The company's legal details printed on self-billing invoices (FIN-7). */
export const invoiceSettingsSchema = z
  .object({
    legalName: text(200),
    address: text(500),
    registrationNumber: text(100),
    taxId: text(100),
    email: z.union([z.literal(''), z.email().max(200)]),
    note: text(1000),
  })
  .strict();

export const paymentSettingsSchema = z
  .object({
    paymentCycleDay: z.number().int().min(1).max(28).optional(),
    paymentCycleWeekday: z.number().int().min(1).max(7).optional(),
    payoutAccountHoldHours: z.number().int().min(0).max(720).optional(),
    approvalSettings: z
      .object({
        risk: stageSettingSchema,
        marketing: stageSettingSchema,
        separateStaff: z.boolean(),
        // Left out: kept as they are (6.69)
        autoSend: z.boolean().optional(),
        confirmApprove: z.boolean().optional(),
      })
      .strict()
      .optional(),
    paymentRequests: z.boolean().optional(),
    splitPayments: z.boolean().optional(),
    methods: z
      .array(
        z
          .object({
            methodKey: z.string().min(1),
            enabled: z.boolean().optional(),
            minAmountCents: z.number().int().min(0).max(100_000_000).optional(),
            feeRule: feeRuleSchema.optional(),
            processingDays: z.number().int().min(0).max(60).optional(),
            countries: countryList.optional(),
            // The payout provider that pays it (FIN-9); null = CSV export and mark paid
            providerId: z.string().min(1).max(40).nullable().optional(),
            // Empty = any currency; crypto methods always pay in their coin
            currencies: z
              .array(z.string().trim().toUpperCase())
              .max(200)
              .refine((l) => l.every(isFiat), 'Choose currencies from the list')
              .transform((l) => [...new Set(l)])
              .optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();

export const paymentInclude = {
  affiliate: {
    select: {
      id: true,
      referralCode: true,
      paymentFrequency: true,
      riskLevel: true,
      user: { select: { name: true, email: true } },
    },
  },
  cycle: { select: { id: true, label: true, frequency: true, cutoff: true } },
  approvedBy: { select: { name: true } },
  paidBy: { select: { name: true } },
  parts: {
    orderBy: { position: 'asc' },
    include: {
      paidBy: { select: { name: true } },
      // The latest attempt through a payout provider (FIN-9)
      transfers: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
          id: true,
          status: true,
          provider: true,
          providerStatus: true,
          reference: true,
          error: true,
          attempts: true,
          nextCheckAt: true,
          sentAt: true,
          completedAt: true,
          createdAt: true,
        },
      },
    },
  },
  approvals: { orderBy: { decidedAt: 'asc' }, include: { decidedBy: { select: { name: true } } } },
  invoices: { where: { status: 'ISSUED' }, select: { id: true, number: true } },
} as const;

type PaymentRow = Awaited<
  ReturnType<typeof prisma.payment.findFirstOrThrow<{ include: typeof paymentInclude }>>
>;

export function presentPayment(p: PaymentRow) {
  return {
    id: p.id,
    status: p.status,
    cycle: p.cycle,
    affiliate: {
      id: p.affiliate.id,
      referralCode: p.affiliate.referralCode,
      name: p.affiliate.user.name,
      email: p.affiliate.user.email,
      frequency: p.affiliate.paymentFrequency,
      riskLevel: p.affiliate.riskLevel,
    },
    commissionCents: p.commissionCents,
    adjustmentCents: p.adjustmentCents,
    amountBaseCents: p.amountBaseCents,
    feeCents: p.feeCents,
    payoutCurrency: p.payoutCurrency,
    amountPayoutCents: p.amountPayoutCents,
    methodKey: p.methodKey,
    accountPreview: p.accountPreview,
    reference: p.reference,
    note: p.note,
    holdReason: p.holdReason,
    approvedBy: p.approvedBy?.name ?? null,
    approvedAt: p.approvedAt,
    exportedAt: p.exportedAt,
    paidBy: p.paidBy?.name ?? null,
    paidAt: p.paidAt,
    requestedAt: p.requestedAt,
    createdAt: p.createdAt,
    parts: p.parts.map(presentPart),
    signOffs: p.approvals.map((a) => ({
      stage: a.stage,
      by: a.decidedBy?.name ?? null,
      at: a.decidedAt,
      note: a.note,
    })),
    invoice: p.invoices[0] ?? null,
  };
}

/** One part of an approved payment (FIN-4b): where it goes, in which currency, and its transfer. */
export function presentPart(x: PaymentRow['parts'][number]) {
  return {
    id: x.id,
    position: x.position,
    status: x.status,
    methodKey: x.methodKey,
    accountPreview: x.accountPreview,
    percent: x.percent,
    amountBaseCents: x.amountBaseCents,
    feeCents: x.feeCents,
    feePaidBy: x.feePaidBy,
    payoutCurrency: x.payoutCurrency,
    fxRate: x.fxRate.toString(),
    amountPayoutCents: x.amountPayoutCents,
    reference: x.reference,
    note: x.note,
    exportedAt: x.exportedAt,
    paidAt: x.paidAt,
    paidBy: x.paidBy?.name ?? null,
    transfer: presentTransfer(x.transfers[0]),
  };
}

export const PROVIDER_LABEL: Record<string, string> = {
  paypal: 'PayPal',
  wise: 'Wise',
  nowpayments: 'NOWPayments',
};

/** A part's latest payout through a provider, and what it waits for (FIN-9). */
function presentTransfer(t: PaymentRow['parts'][number]['transfers'][number] | undefined) {
  if (!t) return null;
  const needsStaff = t.status === 'QUEUED' && t.nextCheckAt === null;
  return {
    id: t.id,
    status: t.status,
    state: needsStaff
      ? ('needs_staff' as const)
      : t.status === 'QUEUED'
        ? ('sending' as const)
        : t.status === 'SENT'
          ? ('waiting' as const)
          : t.status === 'PAID'
            ? ('paid' as const)
            : t.status === 'FAILED'
              ? ('failed' as const)
              : ('cancelled' as const),
    provider: t.provider,
    providerLabel: PROVIDER_LABEL[t.provider] ?? t.provider,
    providerStatus: t.providerStatus,
    reference: t.reference,
    error: t.error,
    attempts: t.attempts,
    nextCheckAt: t.nextCheckAt,
    sentAt: t.sentAt,
    completedAt: t.completedAt,
    createdAt: t.createdAt,
  };
}

/** "123.45" from cents, for CSV files banks and wallets read. */
export function decimal(cents: number | null | undefined): string {
  if (cents == null) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Ledger entries with the running balance, oldest first (the affiliate statement, FIN-10). */
export async function statement(affiliateId: string, opts: { from?: Date; to?: Date } = {}) {
  const [opening, entries] = await Promise.all([
    opts.from
      ? prisma.ledgerEntry.aggregate({
          where: { affiliateId, createdAt: { lt: opts.from } },
          _sum: { amountBaseCents: true },
        })
      : null,
    prisma.ledgerEntry.findMany({
      where: {
        affiliateId,
        ...((opts.from || opts.to) && {
          createdAt: { ...(opts.from && { gte: opts.from }), ...(opts.to && { lt: opts.to }) },
        }),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 5000,
      include: {
        commission: { select: { kind: true, event: { select: { externalId: true, type: true } } } },
        payment: {
          select: { id: true, cycle: { select: { label: true } }, methodKey: true, reference: true },
        },
      },
    }),
  ]);
  const openingCents = opening?._sum.amountBaseCents ?? 0;
  let running = openingCents;
  const rows = entries.map((e) => {
    running += e.amountBaseCents;
    return {
      id: e.id,
      at: e.createdAt,
      type: e.type,
      amountCents: e.amountBaseCents,
      balanceCents: running,
      note: e.note,
      commission: e.commission
        ? { kind: e.commission.kind, order: e.commission.event?.externalId ?? null }
        : null,
      payment: e.payment
        ? {
            id: e.payment.id,
            cycle: e.payment.cycle.label,
            methodKey: e.payment.methodKey,
            reference: e.payment.reference,
          }
        : null,
    };
  });
  return { openingCents, closingCents: running, entries: rows };
}

/**
 * The partner account behind a portal request: the owner's own, or the one a team member works
 * on (PRT-13). `permission` is what the route needs; owners have every portal permission,
 * members only what the owner gave them. `campaignIds` is null when the caller sees every
 * campaign, otherwise the only campaigns they may work with.
 */
export async function requireAffiliate(
  request: Request,
  opts: { allowAgreementsDue?: boolean; permission?: AffiliatePermission } = {},
): Promise<
  | {
      affiliate: { id: string; brandId: string; country: string | null; userId: string };
      email: string;
      name: string;
      /** Set when the caller is a team member, not the owner */
      memberId: string | null;
      permissions: ReadonlySet<AffiliatePermission>;
      campaignIds: string[] | null;
    }
  | { response: NextResponse }
> {
  // The rest of the request works in the brand of the portal address or the partner's choice (ROL-4)
  const brandId = workInBrand(request);
  const userId = request.headers.get('x-user-id');
  if (!userId) return { response: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) };
  const affiliateSelect = {
    id: true,
    brandId: true,
    country: true,
    userId: true,
    status: true,
    user: { select: { status: true } },
  } as const;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: true,
      email: true,
      name: true,
      // A person has one partner account per brand they joined; this request is about one brand
      affiliates: { where: { brandId }, select: affiliateSelect },
      membership: {
        select: {
          id: true,
          permissions: true,
          allCampaigns: true,
          campaignIds: true,
          affiliate: { select: affiliateSelect },
        },
      },
    },
  });
  if (!user) return { response: NextResponse.json({ error: 'User not found' }, { status: 401 }) };
  if (user.role !== 'AFFILIATE')
    return { response: NextResponse.json({ error: 'Affiliate role required' }, { status: 403 }) };
  const own = user.affiliates[0] ?? null;
  const member = own ? null : user.membership?.affiliate.brandId === brandId ? user.membership : null;
  const found = own ?? member?.affiliate;
  if (!found)
    return {
      response: NextResponse.json(
        { error: 'You are not a partner of this brand yet', code: 'NOT_IN_BRAND' },
        { status: 404 },
      ),
    };
  const { user: _owner, status, ...affiliate } = found;
  // Each brand approves a partner on its own; a team member works only while the owner may
  if (status !== 'ACTIVE')
    return {
      response: NextResponse.json(
        member
          ? { error: 'This partner account is not active', code: 'ACCOUNT_INACTIVE' }
          : {
              error: 'Your partner account in this brand is not active',
              code: 'BRAND_ACCOUNT_INACTIVE',
              status,
            },
        { status: 403 },
      ),
    };
  const held = member ? memberPermissions(member.permissions, member.allCampaigns) : ownerPermissions();
  // Through the public API (API-1) only what the key's scopes allow, within what the person may do
  const viaKey = request.headers.get(API_PERMISSIONS_HEADER);
  const permissions =
    viaKey === null ? held : new Set([...held].filter((p) => viaKey.split(',').includes(p)));
  if (opts.permission && !permissions.has(opts.permission))
    return {
      response: NextResponse.json(
        { error: 'You do not have permission to do this', code: 'FORBIDDEN', permission: opts.permission },
        { status: 403 },
      ),
    };
  // A partner who has an agreement to accept (a new one, or a new version) does that first
  // (ONB-2, ONB-7); the portal shows the agreement and the compliance routes stay open
  if (!opts.allowAgreementsDue && (await agreementsDue(prisma, affiliate.id)).length)
    return {
      response: NextResponse.json(
        {
          error: member
            ? 'The account owner must accept the partner agreement first'
            : 'Please accept the partner agreement first',
          code: 'AGREEMENT_REQUIRED',
        },
        { status: 403 },
      ),
    };
  return {
    affiliate,
    email: user.email,
    name: user.name,
    memberId: member?.id ?? null,
    permissions,
    campaignIds: member && !member.allCampaigns ? member.campaignIds : null,
  };
}

/**
 * Refferq's payout endpoints (`/api/admin/payouts` writes and `/api/admin/payouts/auto`) marked
 * commissions paid without a ledger entry, so a partner could be paid twice once the payment cycle
 * (FIN-2..5) exists. They are retired: payments go through payment cycles only.
 */
export function legacyPayoutsGone() {
  return NextResponse.json(
    {
      error: 'Payouts are made through payment cycles: Admin → Payouts (/api/admin/payment-cycles).',
      code: 'GONE',
    },
    { status: 410 },
  );
}

/**
 * Payments in approval that wait for `stage` (FIN-3): for each risk level, the stages it needs
 * before `stage` are signed and `stage` is not. Finance waits once every needed stage is signed.
 */
export function waitingAtStage(
  settings: ApprovalSettings,
  stage: ApprovalStage | 'finance',
): Prisma.PaymentWhereInput {
  const signed = (st: ApprovalStage) => ({ approvals: { some: { stage: st } } });
  const branches: Prisma.PaymentWhereInput[] = [];
  for (const level of RISK_LEVELS) {
    const needed = requiredStages(settings, level);
    if (stage === 'finance') {
      branches.push({ affiliate: { riskLevel: level }, AND: needed.map(signed) });
      continue;
    }
    const at = needed.indexOf(stage);
    if (at < 0) continue;
    branches.push({
      affiliate: { riskLevel: level },
      approvals: { none: { stage } },
      AND: needed.slice(0, at).map(signed),
    });
  }
  return { status: 'IN_APPROVAL', OR: branches.length ? branches : [{ id: { in: [] } }] };
}

/** Where a payment in approval stands: the stages it needs and the one it waits for. */
export function approvalOf(
  settings: ApprovalSettings,
  p: { status: string; affiliate: { riskLevel: string }; approvals: { stage: string }[] },
) {
  if (p.status !== 'IN_APPROVAL') return null;
  const required = requiredStages(settings, p.affiliate.riskLevel);
  return {
    required,
    next: nextStage(
      required,
      p.approvals.map((a) => a.stage),
    ),
  };
}
