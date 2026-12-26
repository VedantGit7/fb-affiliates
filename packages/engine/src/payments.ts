/**
 * The payment cycle (SPEC FIN-1..5): from READY commissions to money sent, through the ledger.
 *
 *   closeCycle         collect READY commissions (hold ended by the cutoff) and carried balances
 *                      into one IN_APPROVAL payment per affiliate
 *   closeDueCycles     the scheduler: close the monthly and weekly cycles that are due
 *   approvePayment     single-stage approval: commissions go to the ledger (COMMISSION entries),
 *                      a negative balance is written off (COM-12), and the payment is APPROVED to
 *                      the affiliate's default payout account, CARRIED (under the minimum, no
 *                      account) or ON_HOLD (the account is new and still held, BEY-5, or the
 *                      partner is HIGH risk, FRD-4)
 *   hold / release / move / reject / adjust      the other approval actions
 *   signOffPayment     a Risk or Marketing sign-off before finance approval (FIN-3 stages)
 *   requestPayment     a partner asks to be paid now: an ad hoc payment of their own (FIN-6)
 *   markPaid           a PAYMENT ledger entry per part sent; when every part is, the payment and
 *                      its commissions become PAID and the self-billing invoice is issued (FIN-7)
 *   markFailed         a part bounced: PAYMENT_CANCELLED entry if it was marked paid
 *   balanceSummary     what the partner portal shows (FIN-10)
 *
 * An approved payment is sent as parts (FIN-4b): one to the partner's default payout account, or
 * one per account when the partner splits payments. Each part has its own fee, currency and rate
 * on the approval date; the ledger keeps the base amount and the payout-currency amount.
 *
 * Every action locks the affiliate row first, so two staff members (or the scheduler) cannot
 * act on the same affiliate's money at once. Ledger entries are append-only; the balance is
 * always their sum.
 */
import type { PaymentFrequency, PaymentStatus, Prisma, PrismaClient } from '@fb/db';
import {
  type ApprovalStage,
  nextStage,
  readApprovalSettings,
  requiredStages,
  STAGE_LABEL,
} from '@fb/shared/approval-stages';
import { convertMinor } from '@fb/shared/currencies';
import { fraudSettings } from '@fb/shared/fraud';
import { PAYOUT_METHODS } from '@fb/shared/payout-methods';
import { writeOffNegative } from './apply';
import { loadCompliance } from './compliance';
import {
  type CycleSettings,
  carryReason,
  dueCycle,
  type FrequencyKey,
  nextCycleDate,
  payoutFee,
  readFeeRule,
  splitAmount,
} from './cycle';
import { fxRate } from './fx';
import { syncInvoice } from './invoices';
import { rejectOverrides } from './overrides';
import { rejectSplitSides } from './splits';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

/** Payments that still need staff, or still owe the affiliate money. */
export const OPEN_PAYMENT: PaymentStatus[] = ['IN_APPROVAL', 'ON_HOLD', 'APPROVED'];
const IN_REVIEW: PaymentStatus[] = ['IN_APPROVAL', 'ON_HOLD'];

/** The start of the hold reason for a payout account whose holder is not the verified name */
export const PAYEE_HOLD = 'payee lock';

export class PaymentError extends Error {
  constructor(
    readonly code: 'not_found' | 'conflict' | 'invalid',
    message: string,
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}

interface Actor {
  by?: string | null;
  now?: Date;
}

const lockAffiliate = (tx: Tx, affiliateId: string) =>
  tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${affiliateId} FOR NO KEY UPDATE`;

async function ledgerBalance(tx: Db, affiliateId: string): Promise<number> {
  const s = await tx.ledgerEntry.aggregate({ where: { affiliateId }, _sum: { amountBaseCents: true } });
  return s._sum.amountBaseCents ?? 0;
}

/** Amount approved in other payments but not paid yet: already in the ledger, not to be paid twice. */
async function approvedUnpaid(tx: Db, affiliateId: string, exceptId?: string): Promise<number> {
  const s = await tx.payment.aggregate({
    where: { affiliateId, status: 'APPROVED', ...(exceptId && { id: { not: exceptId } }) },
    _sum: { amountBaseCents: true },
  });
  return s._sum.amountBaseCents ?? 0;
}

/** A cycle is CLOSED once none of its payments is open; it reopens if one is again. */
export async function refreshCycle(tx: Tx, cycleId: string, now = new Date()): Promise<void> {
  const open = await tx.payment.count({ where: { cycleId, status: { in: OPEN_PAYMENT } } });
  await tx.paymentCycle.update({
    where: { id: cycleId },
    data: open ? { status: 'OPEN', closedAt: null } : { status: 'CLOSED', closedAt: now },
  });
}

// ─── Closing a cycle ──────────────────────────────────────────────

export interface CloseCycleInput extends Actor {
  brandId: string;
  frequency: FrequencyKey;
  label: string;
  cutoff: Date;
  /** Ad hoc cycles: only these affiliates (default: every affiliate paid ad hoc) */
  affiliateIds?: string[];
}

export interface CloseCycleResult {
  cycleId: string;
  created: boolean;
  payments: number;
}

/**
 * Creates the cycle (or finds it: the label is unique per brand and frequency, so the scheduler
 * can run twice) and collects one payment per affiliate. Affiliates who still have a payment in
 * approval or on hold are skipped; their commissions wait for the next cycle.
 */
export async function closeCycle(prisma: PrismaClient, input: CloseCycleInput): Promise<CloseCycleResult> {
  const now = input.now ?? new Date();
  const existing = await prisma.paymentCycle.findUnique({
    where: {
      brandId_frequency_label: { brandId: input.brandId, frequency: input.frequency, label: input.label },
    },
  });
  if (existing) return { cycleId: existing.id, created: false, payments: 0 };
  let cycle: { id: string };
  try {
    cycle = await prisma.paymentCycle.create({
      data: {
        brandId: input.brandId,
        frequency: input.frequency,
        label: input.label,
        cutoff: input.cutoff,
        createdById: input.by ?? null,
        createdAt: now,
      },
      select: { id: true },
    });
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') {
      const other = await prisma.paymentCycle.findUniqueOrThrow({
        where: {
          brandId_frequency_label: { brandId: input.brandId, frequency: input.frequency, label: input.label },
        },
      });
      return { cycleId: other.id, created: false, payments: 0 };
    }
    throw e;
  }

  const frequencyFilter: Prisma.AffiliateWhereInput = input.affiliateIds
    ? { id: { in: input.affiliateIds } }
    : { paymentFrequency: input.frequency as PaymentFrequency };
  const affiliateWhere: Prisma.AffiliateWhereInput = { brandId: input.brandId, ...frequencyFilter };
  // Affiliates with matured commissions, or a positive balance carried from earlier cycles
  const [withCommissions, withBalance] = await Promise.all([
    prisma.commission.findMany({
      where: {
        status: 'READY',
        paymentId: null,
        maturesAt: { lte: input.cutoff },
        affiliate: affiliateWhere,
      },
      distinct: ['affiliateId'],
      select: { affiliateId: true },
    }),
    prisma.ledgerEntry.groupBy({
      by: ['affiliateId'],
      where: { affiliate: affiliateWhere },
      _sum: { amountBaseCents: true },
    }),
  ]);
  const candidates = new Set([
    ...withCommissions.map((c) => c.affiliateId),
    ...withBalance.filter((b) => (b._sum.amountBaseCents ?? 0) > 0).map((b) => b.affiliateId),
  ]);

  let payments = 0;
  for (const affiliateId of [...candidates].sort()) {
    const made = await prisma.$transaction(async (tx) => {
      await lockAffiliate(tx, affiliateId);
      if (await tx.payment.count({ where: { affiliateId, status: { in: IN_REVIEW } } })) return false;
      const commissions = await tx.commission.findMany({
        where: { affiliateId, status: 'READY', paymentId: null, maturesAt: { lte: input.cutoff } },
        select: { id: true, amountCents: true, reversedCents: true },
      });
      const commissionCents = commissions.reduce((s, c) => s + c.amountCents - c.reversedCents, 0);
      if (!commissions.length) {
        const carried = (await ledgerBalance(tx, affiliateId)) - (await approvedUnpaid(tx, affiliateId));
        if (carried <= 0) return false;
      }
      const payment = await tx.payment.create({
        data: { brandId: input.brandId, cycleId: cycle.id, affiliateId, commissionCents, createdAt: now },
        select: { id: true },
      });
      // One array, not one parameter per commission: a busy partner has thousands (step 5.3)
      if (commissions.length)
        await tx.$executeRaw`
          UPDATE commissions SET status = 'IN_APPROVAL', payment_id = ${payment.id}, updated_at = ${now}
          WHERE id = ANY(${commissions.map((c) => c.id)}::text[]) AND status = 'READY'`;
      return true;
    }, CYCLE_TX);
    if (made) payments++;
  }
  await prisma.$transaction((tx) => refreshCycle(tx, cycle.id, now), CYCLE_TX);
  return { cycleId: cycle.id, created: true, payments };
}

/** A payment run's transactions: a partner with thousands of commissions needs more than 5 s */
const CYCLE_TX = { timeout: 120_000, maxWait: 30_000 } as const;

/** The scheduler (connector worker): close each brand's monthly and weekly cycles when due. */
export async function closeDueCycles(
  prisma: PrismaClient,
  opts: { now?: Date; brandIds?: string[] } = {},
): Promise<CloseCycleResult[]> {
  const now = opts.now ?? new Date();
  const brands = await prisma.brand.findMany({
    ...(opts.brandIds && { where: { id: { in: opts.brandIds } } }),
    select: { id: true, paymentCycleDay: true, paymentCycleWeekday: true },
  });
  const out: CloseCycleResult[] = [];
  for (const b of brands) {
    const settings: CycleSettings = { day: b.paymentCycleDay, weekday: b.paymentCycleWeekday };
    for (const frequency of ['MONTHLY', 'WEEKLY'] as const) {
      const due = dueCycle(frequency, now, settings);
      if (!due) continue;
      const r = await closeCycle(prisma, { brandId: b.id, frequency, ...due, now, by: null });
      if (r.created) out.push(r);
    }
  }
  return out;
}

// ─── Approval ─────────────────────────────────────────────────────

type PaymentRow = Prisma.PaymentGetPayload<object>;

/** Reads a payment, locks its affiliate, and reads it again under the lock. */
async function lockedPayment(tx: Tx, id: string): Promise<PaymentRow> {
  const first = await tx.payment.findUnique({ where: { id }, select: { affiliateId: true } });
  if (!first) throw new PaymentError('not_found', 'payment not found');
  await lockAffiliate(tx, first.affiliateId);
  return tx.payment.findUniqueOrThrow({ where: { id } });
}

function requireStatus(p: PaymentRow, allowed: PaymentStatus[], action: string): void {
  if (!allowed.includes(p.status))
    throw new PaymentError('conflict', `cannot ${action} a payment that is ${p.status.toLowerCase()}`);
}

export interface PartPreview {
  accountId: string;
  methodKey: string;
  preview: string;
  /** What this part is paid in */
  currency: string;
  percent: number;
  amountCents: number;
  feeCents: number;
  feePaidBy: 'company' | 'affiliate';
  /** What the partner receives, in the base currency */
  receivedCents: number;
  /** Base units per unit of the payout currency today; null when no rate is known */
  rate: number | null;
  /** What the partner receives, in minor units of the payout currency */
  payoutMinor: number | null;
  heldUntil: Date | null;
  /** Confirmed from the email sent when the account was added */
  confirmed: boolean;
}

export interface PaymentPreview {
  /** Net commissions still to go to the ledger */
  commissionCents: number;
  /** Ledger balance now, plus those commissions, less other approved payments */
  payableCents: number;
  /** The partner's default payout account (or the first part of a split) */
  account: { id: string; methodKey: string; preview: string; holdUntil: Date | null } | null;
  feeCents: number;
  receivedCents: number;
  /** The base currency */
  currency: string;
  /** Why it would carry over instead of being paid, or null */
  carry: string | null;
  /** An account is still held after being added or changed */
  heldUntil: Date | null;
  /** Where the money goes: one part, or one per account of the partner's split */
  parts: PartPreview[];
  /** Why the partner's split is not used this time (a part under its method's minimum…), or null */
  splitSkipped: string | null;
  /** A payout account has not been confirmed by email yet: the payment would be held */
  unconfirmed: boolean;
  /** Payout currencies without a rate for today */
  missingRates: string[];
  /** Why approval cannot convert the amount (no rate, too large for one payment), or null */
  rateProblem: string | null;
}

type AccountWithMethod = Prisma.AffiliatePayoutAccountGetPayload<{ include: { method: true } }>;

const methodLabel = (key: string) =>
  (PAYOUT_METHODS as Record<string, { label: string } | undefined>)[key]?.label ?? key;

/**
 * Where a payment of `payableCents` would go: the accounts of the partner's split when the brand
 * allows splitting and every part reaches its method's minimum, otherwise the default account.
 */
function payoutTargets(
  accounts: AccountWithMethod[],
  payableCents: number,
  splitAllowed: boolean,
): { targets: { account: AccountWithMethod; percent: number }[]; splitSkipped: string | null } {
  const def = accounts.find((a) => a.isDefault) ?? null;
  const single = def ? [{ account: def, percent: 100 }] : [];
  const split = splitAllowed
    ? accounts
        .filter((a) => a.splitPercent != null)
        .sort(
          (a, b) =>
            (b.splitPercent ?? 0) - (a.splitPercent ?? 0) || a.createdAt.getTime() - b.createdAt.getTime(),
        )
    : [];
  if (split.length < 2) return { targets: single, splitSkipped: null };
  const total = split.reduce((t, a) => t + (a.splitPercent ?? 0), 0);
  if (total !== 100) return { targets: single, splitSkipped: 'the split does not add up to 100%' };
  const amounts = splitAmount(
    payableCents,
    split.map((a) => a.splitPercent ?? 0),
  );
  const off = split.find((a) => !a.method.enabled);
  if (off) return { targets: single, splitSkipped: `${methodLabel(off.method.methodKey)} is turned off` };
  const small = split.findIndex((a, i) => amounts[i] < a.method.minAmountCents);
  if (small >= 0)
    return {
      targets: single,
      splitSkipped: `the ${methodLabel(split[small].method.methodKey)} part is under that method's minimum`,
    };
  return { targets: split.map((a) => ({ account: a, percent: a.splitPercent ?? 0 })), splitSkipped: null };
}

/** What approving the payment now would do; also shown to staff in the approval list. */
export async function previewPayment(db: Db, payment: PaymentRow, now = new Date()): Promise<PaymentPreview> {
  const [commissions, balance, others, accounts, brand] = await Promise.all([
    db.commission.findMany({
      where: { paymentId: payment.id, status: 'IN_APPROVAL' },
      select: { amountCents: true, reversedCents: true },
    }),
    ledgerBalance(db, payment.affiliateId),
    approvedUnpaid(db, payment.affiliateId, payment.id),
    db.affiliatePayoutAccount.findMany({
      where: { affiliateId: payment.affiliateId },
      include: { method: true },
      orderBy: { createdAt: 'asc' },
    }),
    db.brand.findUniqueOrThrow({
      where: { id: payment.brandId },
      select: { baseCurrency: true, splitPayments: true },
    }),
  ]);
  const commissionCents = commissions.reduce((s, c) => s + c.amountCents - c.reversedCents, 0);
  const payableCents = Math.max(0, balance + commissionCents - others);
  const { targets, splitSkipped } = payoutTargets(accounts, payableCents, brand.splitPayments);
  const carry =
    targets.length > 1
      ? payableCents > 0
        ? null
        : 'nothing to pay'
      : carryReason(payableCents, targets[0]?.account.method ?? null);
  const base = brand.baseCurrency;
  const amounts =
    targets.length > 1
      ? splitAmount(
          payableCents,
          targets.map((t) => t.percent),
        )
      : [payableCents];
  const parts: PartPreview[] = [];
  for (const [i, t] of targets.entries()) {
    const rule = readFeeRule(t.account.method.feeRule);
    const fee = carry ? { feeCents: 0, receivedCents: 0 } : payoutFee(amounts[i], rule);
    const rate = carry ? null : await fxRate(db, t.account.currency, base, now);
    parts.push({
      accountId: t.account.id,
      methodKey: t.account.method.methodKey,
      preview: t.account.preview,
      currency: t.account.currency,
      percent: t.percent,
      amountCents: amounts[i],
      ...fee,
      feePaidBy: rule.paidBy,
      rate,
      payoutMinor: rate == null ? null : convertMinor(fee.receivedCents, base, t.account.currency, rate),
      heldUntil: t.account.holdUntil && t.account.holdUntil > now ? t.account.holdUntil : null,
      confirmed: t.account.verifiedAt != null,
    });
  }
  const missingRates = [...new Set(parts.filter((x) => x.rate == null).map((x) => x.currency))];
  const tooLarge = parts.find((x) => x.rate != null && x.payoutMinor == null);
  const rateProblem = carry
    ? null
    : missingRates.length
      ? `No exchange rate for ${missingRates.join(', ')} yet: enter one on Payouts → Exchange rates`
      : tooLarge
        ? `The amount is too large to pay in ${tooLarge.currency} in one payment`
        : null;
  const first = targets[0]?.account ?? null;
  const held = parts.map((x) => x.heldUntil).filter((d): d is Date => d != null);
  return {
    commissionCents,
    payableCents,
    account: first
      ? {
          id: first.id,
          methodKey: first.method.methodKey,
          preview: first.preview,
          holdUntil: first.holdUntil,
        }
      : null,
    feeCents: parts.reduce((t, x) => t + x.feeCents, 0),
    receivedCents: parts.reduce((t, x) => t + x.receivedCents, 0),
    currency: base,
    carry,
    heldUntil: held.length ? new Date(Math.max(...held.map((d) => d.getTime()))) : null,
    parts,
    splitSkipped,
    unconfirmed: parts.some((x) => !x.confirmed),
    missingRates: carry ? [] : missingRates,
    rateProblem,
  };
}

// ─── Approval stages (FIN-3) ──────────────────────────────────────

export interface ApprovalState {
  /** Sign-offs this payment needs before finance, in order */
  required: ApprovalStage[];
  signed: { stage: string; by: string | null; byName: string | null; at: Date; note: string | null }[];
  /** The stage it waits for */
  next: ApprovalStage | 'finance';
  separateStaff: boolean;
}

/** Which sign-offs a payment needs (by the partner's risk level today) and which it has. */
export async function approvalState(db: Db, paymentId: string): Promise<ApprovalState> {
  const p = await db.payment.findUnique({
    where: { id: paymentId },
    select: {
      affiliate: { select: { riskLevel: true } },
      brand: { select: { approvalSettings: true } },
      approvals: { include: { decidedBy: { select: { name: true } } }, orderBy: { decidedAt: 'asc' } },
    },
  });
  if (!p) throw new PaymentError('not_found', 'payment not found');
  const settings = readApprovalSettings(p.brand.approvalSettings);
  const required = requiredStages(settings, p.affiliate.riskLevel);
  const signed = p.approvals.map((a) => ({
    stage: a.stage,
    by: a.decidedById,
    byName: a.decidedBy?.name ?? null,
    at: a.decidedAt,
    note: a.note,
  }));
  return {
    required,
    signed,
    next: nextStage(
      required,
      signed.map((x) => x.stage),
    ),
    separateStaff: settings.separateStaff,
  };
}

/**
 * Signs off one stage of a payment in approval. Stages go in order (Risk before Marketing); with
 * "separate staff" a person signs at most one stage of a payment.
 */
export async function signOffPayment(
  prisma: PrismaClient,
  id: string,
  stage: ApprovalStage,
  opts: Actor & { note?: string | null } = {},
): Promise<ApprovalState> {
  const now = opts.now ?? new Date();
  const by = opts.by ?? null;
  return prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, ['IN_APPROVAL'], 'sign off');
    const state = await approvalState(tx, id);
    if (!state.required.includes(stage))
      throw new PaymentError('invalid', `this payment does not go through the ${STAGE_LABEL[stage]} stage`);
    if (state.signed.some((x) => x.stage === stage))
      throw new PaymentError('conflict', `the ${STAGE_LABEL[stage]} stage is already signed off`);
    if (state.next !== stage)
      throw new PaymentError('conflict', `it waits for the ${STAGE_LABEL[state.next]} sign-off first`);
    if (state.separateStaff && by && state.signed.some((x) => x.by === by))
      throw new PaymentError(
        'conflict',
        'you signed off another stage of this payment; someone else signs this one',
      );
    await tx.paymentApproval.create({
      data: {
        paymentId: id,
        stage,
        decidedById: by,
        note: opts.note?.trim().slice(0, 500) || null,
        decidedAt: now,
      },
    });
    return approvalState(tx, id);
  });
}

/**
 * Finance approval (FIN-3), once the payment has every sign-off it needs. A high-risk partner, a
 * compliance item, a held or unconfirmed payout account put the payment ON_HOLD without touching
 * the ledger; a payout currency without a rate stops the approval. Otherwise the commissions are
 * written to the ledger and the payment is APPROVED (its parts to be sent) or CARRIED (the
 * balance waits for the next cycle).
 */
export async function approvePayment(
  prisma: PrismaClient,
  id: string,
  opts: Actor = {},
): Promise<{ status: PaymentStatus; preview: PaymentPreview }> {
  const now = opts.now ?? new Date();
  const by = opts.by ?? null;
  return prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, ['IN_APPROVAL'], 'approve');
    const stages = await approvalState(tx, id);
    if (stages.next !== 'finance')
      throw new PaymentError('conflict', `it waits for the ${STAGE_LABEL[stages.next]} sign-off first`);
    if (stages.separateStaff && by && stages.signed.some((x) => x.by === by))
      throw new PaymentError('conflict', 'you signed off a stage of this payment; someone else approves it');
    await tx.$queryRaw`SELECT id FROM commissions WHERE payment_id = ${id} FOR NO KEY UPDATE`;
    const before = await previewPayment(tx, p, now);
    // A HIGH-risk partner's payment waits (FRD-4): staff lower their risk level to pay them
    const partner = await tx.affiliate.findUniqueOrThrow({
      where: { id: p.affiliateId },
      select: { riskLevel: true, brand: { select: { fraudSettings: true } } },
    });
    if (partner.riskLevel === 'HIGH' && fraudSettings(partner.brand.fraudSettings).holdHighRiskPayments) {
      await tx.payment.update({
        where: { id },
        data: {
          status: 'ON_HOLD',
          holdReason: 'the partner is high risk: lower their risk level on their Risk tab to pay them',
        },
      });
      await refreshCycle(tx, p.cycleId, now);
      return { status: 'ON_HOLD' as const, preview: before };
    }
    // Missing, rejected or expired compliance items that hold payments (BEY-19, ONB-4)
    const compliance = await loadCompliance(tx, p.affiliateId, { now });
    if (compliance.paymentsHeld) {
      await tx.payment.update({
        where: { id },
        data: {
          status: 'ON_HOLD',
          holdReason: `compliance: ${compliance.paymentHolds.join('; ')}`.slice(0, 500),
        },
      });
      await refreshCycle(tx, p.cycleId, now);
      return { status: 'ON_HOLD' as const, preview: before };
    }
    if (before.heldUntil) {
      await tx.payment.update({
        where: { id },
        data: {
          status: 'ON_HOLD',
          holdReason: `new payout account, held until ${before.heldUntil.toISOString()}`,
        },
      });
      await refreshCycle(tx, p.cycleId, now);
      return { status: 'ON_HOLD' as const, preview: before };
    }
    // A payout account added but not confirmed from the email we sent (FIN-4b)
    if (!before.carry && before.unconfirmed) {
      await tx.payment.update({
        where: { id },
        data: {
          status: 'ON_HOLD',
          holdReason: 'payout account not confirmed: the partner has not confirmed it from the email we sent',
        },
      });
      await refreshCycle(tx, p.cycleId, now);
      return { status: 'ON_HOLD' as const, preview: before };
    }
    // Payee lock (FIN-8): the account holder is not the partner's verified name
    const mismatch = before.carry
      ? null
      : await tx.affiliatePayoutAccount.findFirst({
          where: { id: { in: before.parts.map((x) => x.accountId) }, payeeMatch: false },
          select: { preview: true },
        });
    if (mismatch) {
      await tx.payment.update({
        where: { id },
        data: {
          status: 'ON_HOLD',
          holdReason:
            `${PAYEE_HOLD}: the holder of ${mismatch.preview} is not the partner's verified name`.slice(
              0,
              500,
            ),
        },
      });
      await refreshCycle(tx, p.cycleId, now);
      return { status: 'ON_HOLD' as const, preview: before };
    }
    // No rate for the payout currency yet: nothing changes until finance enters one
    if (!before.carry && before.rateProblem) throw new PaymentError('conflict', before.rateProblem);

    const commissions = await tx.commission.findMany({
      where: { paymentId: id, status: 'IN_APPROVAL' },
      select: {
        id: true,
        amountCents: true,
        reversedCents: true,
        kind: true,
        revision: true,
        tierLevel: true,
        sourceAffiliate: { select: { referralCode: true } },
      },
    });
    for (const c of commissions) {
      const net = c.amountCents - c.reversedCents;
      // A negative commission (a payout deduction, a tier adjustment down, a recalculation that
      // took some back) goes in as an adjustment
      if (net !== 0)
        await tx.ledgerEntry.create({
          data: {
            brandId: p.brandId,
            affiliateId: p.affiliateId,
            type: net > 0 ? 'COMMISSION' : 'ADJUSTMENT',
            amountBaseCents: net,
            commissionId: c.id,
            paymentId: id,
            createdById: by,
            createdAt: now,
            ...((net < 0 || c.tierLevel > 0) && { note: ledgerNote(c, net) }),
          },
        });
    }
    await tx.commission.updateMany({
      where: { paymentId: id, status: 'IN_APPROVAL' },
      data: { status: 'APPROVED', approvedBy: by, approvedAt: now },
    });
    await writeOffNegative(tx, p.affiliateId, now, by, id);

    const preview = await previewPayment(tx, p, now);
    if (!preview.carry && preview.rateProblem) throw new PaymentError('conflict', preview.rateProblem);
    const commissionCents = before.commissionCents;
    const common = {
      commissionCents,
      amountBaseCents: preview.payableCents,
      approvedById: by,
      approvedAt: now,
      holdReason: null,
    };
    if (preview.carry || !preview.account) {
      await tx.payment.update({
        where: { id },
        data: { ...common, status: 'CARRIED', note: `Carried to the next cycle: ${preview.carry}` },
      });
    } else {
      const parts = preview.parts;
      const single = parts.length === 1 ? parts[0] : null;
      const oneCurrency = parts.every((x) => x.currency === parts[0].currency);
      await tx.payment.update({
        where: { id },
        data: {
          ...common,
          status: 'APPROVED',
          feeCents: preview.feeCents,
          payoutCurrency: oneCurrency ? parts[0].currency : null,
          amountPayoutCents: oneCurrency ? parts.reduce((t, x) => t + (x.payoutMinor ?? 0), 0) : null,
          payoutAccountId: single?.accountId ?? null,
          methodKey: single ? single.methodKey : 'split',
          accountPreview: single ? single.preview : `${parts.length} payout methods`,
        },
      });
      for (const [position, x] of parts.entries())
        await tx.paymentPart.create({
          data: {
            paymentId: id,
            position,
            payoutAccountId: x.accountId,
            methodKey: x.methodKey,
            accountPreview: x.preview,
            percent: x.percent,
            amountBaseCents: x.amountCents,
            feeCents: x.feeCents,
            feePaidBy: x.feePaidBy,
            payoutCurrency: x.currency,
            fxRate: (x.rate ?? 1).toFixed(10),
            amountPayoutCents: x.payoutMinor ?? 0,
            createdAt: now,
          },
        });
    }
    await refreshCycle(tx, p.cycleId, now);
    return { status: preview.carry ? ('CARRIED' as const) : ('APPROVED' as const), preview };
  });
}

/** Staff hold a payment in approval, with a reason. */
export async function holdPayment(prisma: PrismaClient, id: string, reason: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, ['IN_APPROVAL'], 'hold');
    await tx.payment.update({ where: { id }, data: { status: 'ON_HOLD', holdReason: reason.slice(0, 500) } });
  });
}

/** A held payment goes back to approval. */
export async function releasePayment(prisma: PrismaClient, id: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, ['ON_HOLD'], 'release');
    await tx.payment.update({ where: { id }, data: { status: 'IN_APPROVAL', holdReason: null } });
  });
}

/** Not this cycle: the commissions go back to READY for the next one; the payment is cancelled. */
export async function movePayment(prisma: PrismaClient, id: string, opts: Actor = {}): Promise<void> {
  const now = opts.now ?? new Date();
  await prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, IN_REVIEW, 'move');
    await tx.commission.updateMany({
      where: { paymentId: id, status: 'IN_APPROVAL' },
      data: { status: 'READY', paymentId: null },
    });
    await tx.payment.update({
      where: { id },
      data: { status: 'CANCELLED', note: 'Moved to the next cycle', holdReason: null },
    });
    await refreshCycle(tx, p.cycleId, now);
  });
}

/** The commissions are rejected (they will never be paid); the payment is cancelled. */
export async function rejectPayment(
  prisma: PrismaClient,
  id: string,
  reason: string,
  opts: Actor = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  await prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, IN_REVIEW, 'reject');
    const rejected = await tx.commission.findMany({
      where: { paymentId: id, status: 'IN_APPROVAL' },
      select: { id: true },
    });
    await tx.commission.updateMany({
      where: { paymentId: id, status: 'IN_APPROVAL' },
      data: { status: 'REJECTED', reason: reason.slice(0, 500), approvedBy: opts.by ?? null },
    });
    // The masters' overrides on them go too (MT-2), and a master's share of a split commission
    // takes the sub's side with it (MT-4)
    await rejectOverrides(
      tx,
      rejected.map((c) => c.id),
      reason,
      opts.by ?? null,
    );
    await rejectSplitSides(
      tx,
      rejected.map((c) => c.id),
      reason,
      opts.by ?? null,
    );
    await tx.payment.update({
      where: { id },
      data: { status: 'CANCELLED', note: `Rejected: ${reason}`.slice(0, 500), holdReason: null },
    });
    await refreshCycle(tx, p.cycleId, now);
  });
}

/**
 * A staff adjustment in approval (FIN-3): an ADJUSTMENT ledger entry tied to the payment, with
 * the reason. Positive adds to what is paid, negative takes off. `setPayableCents` instead sets
 * what the payment will pay (the override), as the difference from the preview.
 */
export async function adjustPayment(
  prisma: PrismaClient,
  id: string,
  change: { amountCents: number } | { setPayableCents: number },
  reason: string,
  opts: Actor = {},
): Promise<{ amountCents: number }> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, IN_REVIEW, 'adjust');
    let amount: number;
    if ('amountCents' in change) amount = change.amountCents;
    else {
      if (change.setPayableCents < 0) throw new PaymentError('invalid', 'the amount cannot be negative');
      amount = change.setPayableCents - (await previewPayment(tx, p, now)).payableCents;
    }
    if (!Number.isInteger(amount) || amount === 0)
      throw new PaymentError('invalid', 'the adjustment must be a whole number of cents, not zero');
    await tx.ledgerEntry.create({
      data: {
        brandId: p.brandId,
        affiliateId: p.affiliateId,
        type: 'ADJUSTMENT',
        amountBaseCents: amount,
        paymentId: id,
        note: reason.slice(0, 500),
        createdById: opts.by ?? null,
        createdAt: now,
      },
    });
    await tx.payment.update({ where: { id }, data: { adjustmentCents: { increment: amount } } });
    return { amountCents: amount };
  });
}

// ─── Sending ──────────────────────────────────────────────────────

/**
 * Money sent (FIN-5): a PAYMENT ledger entry for each part sent (one part, or every part still to
 * send). When no part is left to send the payment is PAID, the affiliate's approved commissions
 * (this payment's, and those left from carried or failed payments) become PAID, and the
 * self-billing invoice is issued (FIN-7).
 */
export async function markPaid(
  prisma: PrismaClient,
  id: string,
  opts: Actor & { reference?: string | null; paidAt?: Date; partId?: string; transferId?: string } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  const paidAt = opts.paidAt ?? now;
  const by = opts.by ?? null;
  await prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, ['APPROVED'], 'mark paid');
    const parts = await tx.paymentPart.findMany({ where: { paymentId: id }, orderBy: { position: 'asc' } });
    const targets = opts.partId
      ? parts.filter((x) => x.id === opts.partId)
      : parts.filter((x) => x.status === 'TO_SEND');
    if (opts.partId && !targets.length) throw new PaymentError('not_found', 'payment part not found');
    if (targets.some((x) => x.status !== 'TO_SEND'))
      throw new PaymentError('conflict', 'this part is already marked paid or failed');
    if (!targets.length) throw new PaymentError('conflict', 'nothing is left to send');
    await settleTransfers(tx, targets, opts.transferId, now);
    const reference = opts.reference?.trim().slice(0, 200) || null;
    for (const x of targets) {
      await tx.ledgerEntry.create({
        data: {
          brandId: p.brandId,
          affiliateId: p.affiliateId,
          type: 'PAYMENT',
          amountBaseCents: -x.amountBaseCents,
          payoutCurrency: x.payoutCurrency,
          amountPayoutCents: -x.amountPayoutCents,
          paymentId: id,
          paymentPartId: x.id,
          note: reference ? `Reference ${reference}`.slice(0, 500) : null,
          createdById: by,
          createdAt: now,
        },
      });
      await tx.paymentPart.update({
        where: { id: x.id },
        data: { status: 'PAID', paidAt, paidById: by, reference },
      });
    }
    await settlePayment(tx, p, { now, by, paidAt, reference: parts.length === 1 ? reference : undefined });
  });
}

/**
 * A part (or every part not failed yet) could not be delivered or bounced. A part marked paid gets
 * a PAYMENT_CANCELLED entry that puts the money back in the balance. Once no part is left to send,
 * the payment is FAILED and the balance is collected again by the next cycle.
 */
export async function markFailed(
  prisma: PrismaClient,
  id: string,
  reason: string,
  opts: Actor & { partId?: string; transferId?: string } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  const by = opts.by ?? null;
  await prisma.$transaction(async (tx) => {
    const p = await lockedPayment(tx, id);
    requireStatus(p, ['APPROVED', 'PAID'], 'mark failed');
    const parts = await tx.paymentPart.findMany({ where: { paymentId: id }, orderBy: { position: 'asc' } });
    const targets = opts.partId
      ? parts.filter((x) => x.id === opts.partId)
      : parts.filter((x) => x.status !== 'FAILED');
    if (opts.partId && !targets.length) throw new PaymentError('not_found', 'payment part not found');
    if (targets.some((x) => x.status === 'FAILED'))
      throw new PaymentError('conflict', 'this part already failed');
    await settleTransfers(tx, targets, opts.transferId, now);
    for (const x of targets) {
      if (x.status === 'PAID')
        await tx.ledgerEntry.create({
          data: {
            brandId: p.brandId,
            affiliateId: p.affiliateId,
            type: 'PAYMENT_CANCELLED',
            amountBaseCents: x.amountBaseCents,
            payoutCurrency: x.payoutCurrency,
            amountPayoutCents: x.amountPayoutCents,
            paymentId: id,
            paymentPartId: x.id,
            note: `Payment failed: ${reason}`.slice(0, 500),
            createdById: by,
            createdAt: now,
          },
        });
      await tx.paymentPart.update({
        where: { id: x.id },
        data: { status: 'FAILED', note: `Failed: ${reason}`.slice(0, 500) },
      });
    }
    await settlePayment(tx, p, { now, by, failReason: reason });
  });
}

/**
 * A part being paid through a provider (FIN-9) is settled by the provider's answer, not by hand:
 * while the provider has it, marking it paid or failed is refused. A transfer still waiting to be
 * sent, or waiting for staff, is closed when staff settle the part themselves.
 */
async function settleTransfers(tx: Tx, parts: { id: string }[], transferId: string | undefined, now: Date) {
  const open = await tx.payoutTransfer.findMany({
    where: {
      partId: { in: parts.map((x) => x.id) },
      status: { in: ['QUEUED', 'SENT'] },
      ...(transferId && { id: { not: transferId } }),
    },
    select: { id: true, status: true, providerStatus: true, provider: true },
  });
  const busy = open.find((t) => t.status === 'SENT' || t.providerStatus === SENDING);
  if (busy)
    throw new PaymentError(
      'conflict',
      `this part is being paid through ${PROVIDER_LABEL[busy.provider] ?? busy.provider}: wait for its answer`,
    );
  if (open.length)
    await tx.payoutTransfer.updateMany({
      where: { id: { in: open.map((t) => t.id) } },
      data: { status: 'CANCELLED', error: 'Settled by hand', completedAt: now, nextCheckAt: null },
    });
}

/** A transfer's providerStatus while a request to the provider is under way (payout-transfers.ts) */
export const SENDING = 'sending';
const PROVIDER_LABEL: Record<string, string> = { paypal: 'PayPal', wise: 'Wise', nowpayments: 'NOWPayments' };

/**
 * The payment's status from its parts: APPROVED while a part is left to send, else PAID when every
 * part was paid, else FAILED. Keeps the commissions and the invoice in step.
 */
async function settlePayment(
  tx: Tx,
  p: PaymentRow,
  o: { now: Date; by: string | null; paidAt?: Date; reference?: string | null; failReason?: string },
): Promise<void> {
  const parts = await tx.paymentPart.findMany({
    where: { paymentId: p.id },
    select: { status: true, paidAt: true },
  });
  if (parts.some((x) => x.status === 'TO_SEND')) return;
  const failed = parts.some((x) => x.status === 'FAILED');
  if (!failed) {
    const paidAt = o.paidAt ?? o.now;
    await tx.commission.updateMany({
      where: {
        affiliateId: p.affiliateId,
        status: 'APPROVED',
        OR: [{ paymentId: p.id }, { payment: { status: { in: ['CARRIED', 'FAILED'] } } }],
      },
      data: { status: 'PAID', paidAt },
    });
    await tx.payment.update({
      where: { id: p.id },
      data: {
        status: 'PAID',
        paidAt,
        paidById: o.by,
        ...(o.reference !== undefined && { reference: o.reference }),
      },
    });
  } else if (p.status !== 'FAILED') {
    // Its commissions wait for the payment that sends the balance again
    if (p.status === 'PAID')
      await tx.commission.updateMany({
        where: { paymentId: p.id, status: 'PAID' },
        data: { status: 'APPROVED', paidAt: null },
      });
    await tx.payment.update({
      where: { id: p.id },
      data: {
        status: 'FAILED',
        note: `Failed: ${o.failReason ?? 'a part could not be sent'}`.slice(0, 500),
      },
    });
  }
  await syncInvoice(tx, p.id, o.now);
  await refreshCycle(tx, p.cycleId, o.now);
}

// ─── Payment requests (FIN-6) ─────────────────────────────────────

export interface RequestStatus {
  /** The brand lets partners ask to be paid */
  enabled: boolean;
  /** Ready to pay now: the balance plus commissions whose hold is over, less approved payments */
  availableCents: number;
  /** The default payout method's minimum */
  minimumCents: number | null;
  currency: string;
  /** Whether a request can be made now, and if not, why */
  canRequest: boolean;
  reason: string | null;
}

/** What the partner portal shows next to "Request a payment". */
export async function paymentRequestStatus(
  db: Db,
  affiliateId: string,
  now = new Date(),
): Promise<RequestStatus> {
  const a = await db.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { brand: { select: { paymentRequests: true, baseCurrency: true } } },
  });
  const [balance, approved, ready, open, account] = await Promise.all([
    ledgerBalance(db, affiliateId),
    approvedUnpaid(db, affiliateId),
    db.commission.aggregate({
      where: { affiliateId, status: 'READY', paymentId: null, maturesAt: { lte: now } },
      _sum: { amountCents: true, reversedCents: true },
    }),
    db.payment.count({ where: { affiliateId, status: { in: OPEN_PAYMENT } } }),
    db.affiliatePayoutAccount.findFirst({
      where: { affiliateId, isDefault: true },
      include: { method: true },
    }),
  ]);
  const availableCents = Math.max(
    0,
    balance - approved + (ready._sum.amountCents ?? 0) - (ready._sum.reversedCents ?? 0),
  );
  const minimumCents = account?.method.minAmountCents ?? null;
  let reason: string | null = null;
  if (!a.brand.paymentRequests) reason = 'Payment requests are not open.';
  else if (open) reason = 'You have a payment in progress. You can ask again once it has been sent.';
  else if (!account) reason = 'Add a payout method first.';
  else if (!account.verifiedAt) reason = 'Confirm your payout method from the email we sent you first.';
  else if (!account.method.enabled) reason = 'Your payout method is turned off. Choose another one.';
  else if (availableCents <= 0) reason = 'Nothing is ready to be paid yet.';
  else if (minimumCents != null && availableCents < minimumCents)
    reason = 'You are under the minimum for your payout method.';
  return {
    enabled: a.brand.paymentRequests,
    availableCents,
    minimumCents,
    currency: a.brand.baseCurrency,
    canRequest: reason == null,
    reason,
  };
}

/**
 * The partner asks to be paid now (FIN-6): an ad hoc cycle of their own collects what is ready,
 * and the payment goes through approval like any other. Refused (PaymentError invalid) with the
 * reason when a request cannot be made.
 */
export async function requestPayment(
  prisma: PrismaClient,
  affiliateId: string,
  opts: { now?: Date } = {},
): Promise<{ paymentId: string; cycleId: string }> {
  const now = opts.now ?? new Date();
  const status = await paymentRequestStatus(prisma, affiliateId, now);
  if (!status.canRequest)
    throw new PaymentError('invalid', status.reason ?? 'A payment cannot be requested now.');
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { brandId: true, referralCode: true },
  });
  // Unique per brand and frequency; seconds and the partner's code keep two partners apart
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const label = `req-${a.referralCode}-${stamp}`.slice(0, 40);
  const r = await closeCycle(prisma, {
    brandId: a.brandId,
    frequency: 'ADHOC',
    label,
    cutoff: now,
    affiliateIds: [affiliateId],
    by: null,
    now,
  });
  const payment = await prisma.payment.findFirst({
    where: { cycleId: r.cycleId, affiliateId },
    select: { id: true },
  });
  if (!payment)
    throw new PaymentError('conflict', 'Nothing could be collected for a payment. Please try again later.');
  await prisma.payment.update({ where: { id: payment.id }, data: { requestedAt: now } });
  return { paymentId: payment.id, cycleId: r.cycleId };
}

// ─── Balance (portal, FIN-10) ─────────────────────────────────────

export interface BalanceSummary {
  currency: string;
  /** In the ledger: approved and not paid yet (may be negative after a clawback) */
  balanceCents: number;
  /** Earned, still in the hold period */
  pendingCents: number;
  /** Hold over, waiting for the next cycle */
  readyCents: number;
  /** Collected into a payment that staff are reviewing */
  inApprovalCents: number;
  /** Approved and about to be sent */
  approvedCents: number;
  paidCents: number;
  frequency: FrequencyKey;
  nextPaymentDate: Date | null;
}

export async function balanceSummary(db: Db, affiliateId: string, now = new Date()): Promise<BalanceSummary> {
  const affiliate = await db.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: {
      paymentFrequency: true,
      brand: { select: { baseCurrency: true, paymentCycleDay: true, paymentCycleWeekday: true } },
    },
  });
  const [byStatus, balance, approved, paid] = await Promise.all([
    db.commission.groupBy({
      by: ['status'],
      where: {
        affiliateId,
        OR: [{ eventId: { not: null } }, { earnedAt: { not: null } }],
        status: { in: ['PENDING', 'READY', 'IN_APPROVAL'] },
      },
      _sum: { amountCents: true, reversedCents: true },
    }),
    ledgerBalance(db, affiliateId),
    approvedUnpaid(db, affiliateId),
    db.ledgerEntry.aggregate({
      where: { affiliateId, type: { in: ['PAYMENT', 'PAYMENT_CANCELLED'] } },
      _sum: { amountBaseCents: true },
    }),
  ]);
  const net = (s: string) => {
    const row = byStatus.find((r) => r.status === s);
    return (row?._sum.amountCents ?? 0) - (row?._sum.reversedCents ?? 0);
  };
  return {
    currency: affiliate.brand.baseCurrency,
    balanceCents: balance,
    pendingCents: net('PENDING'),
    readyCents: net('READY'),
    inApprovalCents: net('IN_APPROVAL'),
    approvedCents: approved,
    paidCents: 0 - (paid._sum.amountBaseCents ?? 0),
    frequency: affiliate.paymentFrequency,
    nextPaymentDate: nextCycleDate(affiliate.paymentFrequency, now, {
      day: affiliate.brand.paymentCycleDay,
      weekday: affiliate.brand.paymentCycleWeekday,
    }),
  };
}

/** The ledger note for a commission that takes money back. */
/** The note on a ledger entry: what a negative amount was, and whose commission an override is on. */
function ledgerNote(
  c: {
    kind: string | null;
    revision: number;
    tierLevel: number;
    sourceAffiliate: { referralCode: string } | null;
  },
  net: number,
): string {
  if (c.kind === 'SPLIT') {
    const other = c.sourceAffiliate?.referralCode ?? 'a removed partner';
    return c.tierLevel > 0
      ? `Split commission: ${other}'s share to you`
      : `Split commission: your share to ${other}`;
  }
  if (c.tierLevel > 0) {
    const sub = c.sourceAffiliate?.referralCode ?? 'a removed partner';
    // The partner's portal translates these sentences by pattern (@fb/i18n server.json)
    return net < 0
      ? `Sub-affiliate override: ${sub}, level ${c.tierLevel}. ${negativeNote(c)}`
      : `Sub-affiliate override: ${sub}, level ${c.tierLevel}`;
  }
  return negativeNote(c);
}

function negativeNote(c: { kind: string | null; revision: number }): string {
  if (c.revision > 0) return 'Recalculation: commission corrected down';
  if (c.kind === 'TIER_ADJUSTMENT') return 'Tier adjustment: the period ended in a lower tier';
  if (c.kind === 'HWM_ADJUSTMENT')
    return 'High-water mark: RevShare held back until net revenue passes its peak';
  if (c.kind === 'FORMULA') return 'Formula plan: the period came to less than was paid';
  if (c.kind === 'CPC') return 'CPC: fewer paid clicks after bot clicks were found';
  if (c.kind === 'IB') return 'IB: the day paid less after trades or rates changed';
  if (c.kind === 'SPLIT')
    return 'Split commission: the share of a commission given to or received from a master';
  if (c.kind === 'BINARY') return 'Binary bonus: the period paid less after refunds';
  if (c.kind === 'LOYALTY_BONUS') return 'Loyalty bonus: late changes put the period at a lower level';
  return 'RevShare taken back for a trader payout';
}
