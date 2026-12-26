/**
 * Creating and changing commission plans (SPEC COM-1..20), and the four-eyes rule (COM-13): with
 * the brand's "plan changes need approval" setting on, a change is stored as a request and only a
 * second person with `plans.approve` applies it. The person who asked can never approve it. An
 * approval re-runs every check against the plan as it is then, and is refused when the plan has
 * changed since the request (its version moved on), so a stale request can never undo a newer
 * change.
 */
import type { Prisma } from '@fb/db';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import {
  type CreatePlan,
  createPlanSchema,
  mergedPlanIssue,
  planData,
  planInclude,
  planKpiKeys,
  presentPlan,
  ruleRows,
  type UpdatePlan,
  updatePlanSchema,
} from '@/lib/plans';
import { checkPlanKpis, checkRuleProducts } from '@/lib/plans-db';
import { prisma } from '@/lib/prisma';

export class PlanChangeError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PlanChangeError';
  }
}

type PlanRow = Prisma.CommissionPlanGetPayload<{ include: typeof planInclude }>;

/** Whether plan changes wait for a second person (COM-13). */
export async function approvalRequired(): Promise<boolean> {
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { planChangeApproval: true },
  });
  return brand.planChangeApproval;
}

// ─── Checks and writes ────────────────────────────────────────────

export async function checkCreate(p: CreatePlan): Promise<void> {
  const productIssue = await checkRuleProducts(p.productRules.map((r) => r.productId));
  if (productIssue) throw new PlanChangeError(400, productIssue);
  const kpiIssue = await checkPlanKpis(p);
  if (kpiIssue) throw new PlanChangeError(400, kpiIssue);
}

export async function createPlan(p: CreatePlan): Promise<PlanRow> {
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandNow() } });
  return prisma.$transaction(async (tx) => {
    const created = await tx.commissionPlan.create({
      data: {
        brandId: brandNow(),
        name: p.name,
        type: p.type,
        // Plans pay in the base currency (event amounts are converted to it)
        currency: brand.baseCurrency,
        ...(planData(p, p.type) as object),
      } as Prisma.CommissionPlanUncheckedCreateInput,
    });
    if (p.productRules.length)
      await tx.commissionPlanProductRule.createMany({ data: ruleRows(created.id, p.productRules) });
    return tx.commissionPlan.findUniqueOrThrow({ where: { id: created.id }, include: planInclude });
  });
}

/** The plan as it is now, after checking a change against it. */
export async function checkUpdate(id: string, patch: UpdatePlan) {
  const current = await prisma.commissionPlan.findUnique({ where: { id } });
  if (!current) throw new PlanChangeError(404, 'Plan not found');
  const issue = mergedPlanIssue(current, patch);
  if (issue) throw new PlanChangeError(400, issue);
  if (patch.productRules) {
    const productIssue = await checkRuleProducts(patch.productRules.map((r) => r.productId));
    if (productIssue) throw new PlanChangeError(400, productIssue);
  }
  if (patch.qualification || patch.tiers || patch.formula) {
    const kpiIssue = await checkPlanKpis({
      qualification: patch.qualification,
      tiers: patch.tiers,
      formula: patch.formula,
    });
    if (kpiIssue) throw new PlanChangeError(400, kpiIssue);
  }
  if (patch.status === 'ARCHIVED' && current.status === 'ACTIVE') {
    const inUse = await prisma.planAssignment.count({
      where: { planId: id, OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }] },
    });
    if (inUse)
      throw new PlanChangeError(
        409,
        `The plan is assigned (${inUse} active or scheduled). End those assignments first.`,
      );
  }
  return current;
}

/** Applies a change; `expectVersion` refuses it if the plan changed meanwhile. */
export async function updatePlan(id: string, patch: UpdatePlan, expectVersion?: number): Promise<PlanRow> {
  const current = await checkUpdate(id, patch);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.commissionPlan.updateMany({
      where: { id, ...(expectVersion != null && { version: expectVersion }) },
      data: {
        ...(planData(patch, patch.type ?? current.type) as Prisma.CommissionPlanUpdateManyMutationInput),
        ...(patch.status && { status: patch.status }),
        version: { increment: 1 },
      },
    });
    if (!updated.count)
      throw new PlanChangeError(
        409,
        'The plan has changed since this was asked for. Ask for the change again.',
      );
    if (patch.productRules) {
      await tx.commissionPlanProductRule.deleteMany({ where: { planId: id } });
      if (patch.productRules.length)
        await tx.commissionPlanProductRule.createMany({ data: ruleRows(id, patch.productRules) });
    }
    return tx.commissionPlan.findUniqueOrThrow({ where: { id }, include: planInclude });
  });
}

export function createAuditPayload(p: CreatePlan) {
  return {
    name: p.name,
    type: p.type,
    rules: p.productRules.length,
    milestones: p.milestones.length,
    kpis: planKpiKeys(p),
    tiers: p.tiers ? `${p.tiers.mode} ${p.tiers.kpi} ${p.tiers.levels.length}` : null,
    overrides: p.overrides,
    binary: p.binary,
    formula: p.formula?.expression ?? null,
    highWaterMark: p.highWaterMark,
  };
}

// ─── What a change changes (for the approver) ─────────────────────

export interface FieldChange {
  field: string;
  from: string | null;
  to: string | null;
}

const show = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 400 ? `${s.slice(0, 399)}…` : s;
};

/** The fields a change sets to something new, with before and after, as text. */
export function fieldChanges(current: PlanRow | null, payload: Record<string, unknown>): FieldChange[] {
  const before = current ? (presentPlan(current) as unknown as Record<string, unknown>) : {};
  const out: FieldChange[] = [];
  for (const [field, value] of Object.entries(payload)) {
    let from: unknown = before[field];
    let to: unknown = value;
    if (field === 'productRules') {
      const strip = (rules: unknown) =>
        Array.isArray(rules)
          ? rules.map((r) => {
              const { id: _id, productName: _name, ...rest } = r as Record<string, unknown>;
              return rest;
            })
          : rules;
      from = strip(from);
      to = strip(to);
    }
    const a = show(from);
    const b = show(to);
    if (a !== b) out.push({ field, from: a, to: b });
  }
  return out;
}

// ─── Requests (COM-13) ────────────────────────────────────────────

export type RequestRow = Prisma.PlanChangeRequestGetPayload<{
  include: {
    plan: { select: { name: true; version: true } };
    requestedBy: { select: { id: true; name: true; email: true } };
    decidedBy: { select: { id: true; name: true; email: true } };
  };
}>;

export const requestInclude = {
  plan: { select: { name: true, version: true } },
  requestedBy: { select: { id: true, name: true, email: true } },
  decidedBy: { select: { id: true, name: true, email: true } },
} as const;

export function presentRequest(r: RequestRow, viewerId?: string | null) {
  const payload = r.payload as Record<string, unknown>;
  return {
    id: r.id,
    action: r.action,
    planId: r.planId,
    planName: r.plan?.name ?? (typeof payload.name === 'string' ? payload.name : null),
    planVersion: r.planVersion,
    // A pending change to a plan that has moved on can no longer be approved
    stale:
      r.status === 'PENDING' && r.action === 'UPDATE' && r.plan != null && r.plan.version !== r.planVersion,
    changes: r.changes as unknown as FieldChange[],
    status: r.status,
    note: r.note,
    requestedBy: r.requestedBy,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt,
    createdAt: r.createdAt,
    mine: viewerId != null && r.requestedById === viewerId,
  };
}

/** Stores a checked create or update as a request. Only one request per plan may wait at a time. */
export async function requestChange(input: {
  action: 'CREATE' | 'UPDATE';
  planId?: string;
  payload: CreatePlan | UpdatePlan;
  requestedById: string;
}): Promise<RequestRow> {
  let current: PlanRow | null = null;
  if (input.action === 'UPDATE') {
    current = await prisma.commissionPlan.findUnique({ where: { id: input.planId }, include: planInclude });
    if (!current) throw new PlanChangeError(404, 'Plan not found');
    const waiting = await prisma.planChangeRequest.count({
      where: { planId: current.id, status: 'PENDING' },
    });
    if (waiting)
      throw new PlanChangeError(
        409,
        'A change to this plan is already waiting for approval. Wait for it, or cancel it first.',
      );
  }
  const changes = fieldChanges(current, input.payload as Record<string, unknown>);
  if (input.action === 'UPDATE' && !changes.length) throw new PlanChangeError(400, 'Nothing would change');
  return prisma.planChangeRequest.create({
    data: {
      brandId: brandNow(),
      action: input.action,
      planId: current?.id ?? null,
      planVersion: current?.version ?? null,
      payload: input.payload as Prisma.InputJsonObject,
      changes: changes as unknown as Prisma.InputJsonArray,
      requestedById: input.requestedById,
    },
    include: requestInclude,
  });
}

/**
 * Approves (applies) or rejects a waiting request. The approver must be someone else than the
 * person who asked. Returns the request and, when approved, the plan as it now is.
 */
export async function decideChange(input: {
  id: string;
  decision: 'APPROVE' | 'REJECT';
  staffId: string;
  note?: string | null;
}): Promise<{ request: RequestRow; plan: PlanRow | null }> {
  const r = await prisma.planChangeRequest.findUnique({ where: { id: input.id } });
  if (!r) throw new PlanChangeError(404, 'Request not found');
  if (r.status !== 'PENDING')
    throw new PlanChangeError(409, `The request is already ${r.status.toLowerCase()}`);
  if (r.requestedById === input.staffId)
    throw new PlanChangeError(403, 'You asked for this change, so someone else has to approve or reject it');

  // Claim the request first, so two approvers can never both apply it
  const claim = await prisma.planChangeRequest.updateMany({
    where: { id: r.id, status: 'PENDING' },
    data: {
      status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      decidedById: input.staffId,
      decidedAt: new Date(),
      note: input.note ?? null,
    },
  });
  if (!claim.count) throw new PlanChangeError(409, 'Someone else decided this request just now');

  let plan: PlanRow | null = null;
  if (input.decision === 'APPROVE') {
    try {
      if (r.action === 'CREATE') {
        const p = createPlanSchema.parse(r.payload);
        await checkCreate(p);
        plan = await createPlan(p);
        await prisma.planChangeRequest.update({ where: { id: r.id }, data: { planId: plan.id } });
      } else {
        const patch = updatePlanSchema.parse(r.payload);
        plan = await updatePlan(r.planId as string, patch, r.planVersion ?? undefined);
      }
    } catch (e) {
      // Not applied: the request waits again (or the approver rejects it)
      await prisma.planChangeRequest.update({
        where: { id: r.id },
        data: { status: 'PENDING', decidedById: null, decidedAt: null, note: null },
      });
      if (e instanceof PlanChangeError) throw e;
      if (e instanceof z.ZodError)
        throw new PlanChangeError(400, 'The requested change is no longer valid. Reject it and ask again.');
      throw e;
    }
  }
  const request = await prisma.planChangeRequest.findUniqueOrThrow({
    where: { id: r.id },
    include: requestInclude,
  });
  return { request, plan };
}

/** The person who asked withdraws a waiting request. */
export async function cancelChange(id: string, staffId: string): Promise<RequestRow> {
  const r = await prisma.planChangeRequest.findUnique({ where: { id } });
  if (!r) throw new PlanChangeError(404, 'Request not found');
  if (r.requestedById !== staffId) throw new PlanChangeError(403, 'Only the person who asked can cancel it');
  const done = await prisma.planChangeRequest.updateMany({
    where: { id, status: 'PENDING' },
    data: { status: 'CANCELLED', decidedById: staffId, decidedAt: new Date() },
  });
  if (!done.count) throw new PlanChangeError(409, `The request is already ${r.status.toLowerCase()}`);
  return prisma.planChangeRequest.findUniqueOrThrow({ where: { id }, include: requestInclude });
}
