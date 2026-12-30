/**
 * Partner management for the back office (SPEC ADM-1, ADM-2, ADM-4, ADM-5): status changes with
 * reasons and history, managers with history, tags and groups, and the partners grid query.
 */
import type { Prisma, PrismaClient, UserStatus } from '@fb/db';
import {
  checkStatusChange,
  normaliseTags,
  PARTNER_STATUSES,
  type PartnerStatus,
  type StoredStatus,
} from '@fb/shared/partners';
import { z } from 'zod';
import { staffPermissions } from '@/lib/access';
import { countryCode } from '@/lib/country-input';
import { type PartnerStats, partnerStats } from './partner-stats';

type Db = PrismaClient;

// ─── Status changes (ADM-2) ──────────────────────────────────────────

export interface StatusChangeResult {
  affiliateId: string;
  ok: boolean;
  error?: string;
  from?: StoredStatus;
  /** The partner was approved for the first time (send the approval email). */
  approved?: boolean;
  email?: string;
  name?: string;
}

/**
 * Moves one partner to a new status, in one transaction with the partner's row locked: checks the
 * move is allowed, updates the user status, keeps the reason and the history, and signs the partner
 * out when they lose access. `actorId` null means the system (auto-approve).
 */
export async function changePartnerStatus(
  db: Db,
  input: {
    affiliateId: string;
    to: PartnerStatus;
    reason?: string | null;
    actorId: string | null;
    /** Only from this status (a partner deciding on an application: it must still be waiting) */
    onlyFrom?: StoredStatus;
  },
): Promise<StatusChangeResult> {
  const reason = input.reason?.trim() || null;
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM affiliates WHERE id = ${input.affiliateId} FOR NO KEY UPDATE`;
    if (!rows.length) return { affiliateId: input.affiliateId, ok: false, error: 'Partner not found' };
    const a = await tx.affiliate.findUniqueOrThrow({
      where: { id: input.affiliateId },
      select: { userId: true, approvedAt: true, status: true, user: { select: { email: true, name: true } } },
    });
    const from = a.status as StoredStatus;
    if (input.onlyFrom && from !== input.onlyFrom)
      return {
        affiliateId: input.affiliateId,
        ok: false,
        error: 'This application has already been decided',
        from,
      };
    const error = checkStatusChange(from, input.to, reason);
    if (error) return { affiliateId: input.affiliateId, ok: false, error, from };
    const firstApproval = input.to === 'ACTIVE' && !a.approvedAt;
    await tx.affiliate.update({
      where: { id: input.affiliateId },
      data: {
        status: input.to as UserStatus,
        statusReason: reason,
        ...(firstApproval && { approvedAt: new Date() }),
      },
    });
    await tx.affiliateStatusChange.create({
      data: {
        affiliateId: input.affiliateId,
        fromStatus: from as UserStatus,
        toStatus: input.to as UserStatus,
        reason,
        changedById: input.actorId,
      },
    });
    // The person may sign in while any of their partner accounts (one per brand) is active
    if ((await syncSignIn(tx, a.userId, input.to as UserStatus)) !== 'ACTIVE')
      await tx.session.deleteMany({ where: { userId: a.userId } });
    return {
      affiliateId: input.affiliateId,
      ok: true,
      from,
      approved: firstApproval,
      email: a.user.email,
      name: a.user.name,
    };
  });
}

export const statusChangeInput = z.object({
  status: z.enum(PARTNER_STATUSES),
  reason: z.string().trim().max(500).optional().nullable(),
});

// ─── Managers (ADM-4) ────────────────────────────────────────────────

/** Staff who can be assigned as an affiliate manager: active staff who can see affiliates. */
export async function managerCandidates(db: Db) {
  const staff = await db.user.findMany({
    where: { role: 'ADMIN', status: 'ACTIVE', staffRole: { not: null } },
    select: { id: true, name: true, email: true, staffRole: true },
    orderBy: { name: 'asc' },
  });
  const out: { id: string; name: string; email: string }[] = [];
  for (const s of staff)
    if ((await staffPermissions(s.staffRole)).has('affiliates.view'))
      out.push({ id: s.id, name: s.name, email: s.email });
  return out;
}

/** Assigns (or removes, with null) a partner's manager and records the change. No-op if unchanged. */
export async function setPartnerManager(
  db: Db,
  input: { affiliateId: string; managerId: string | null; actorId: string },
): Promise<{ ok: boolean; error?: string; changed?: boolean }> {
  if (input.managerId) {
    const ok = (await managerCandidates(db)).some((m) => m.id === input.managerId);
    if (!ok) return { ok: false, error: 'Choose an active staff member who can see partners' };
  }
  return db.$transaction(async (tx) => {
    const a = await tx.affiliate.findUnique({
      where: { id: input.affiliateId },
      select: { managerId: true },
    });
    if (!a) return { ok: false, error: 'Partner not found' };
    if (a.managerId === input.managerId) return { ok: true, changed: false };
    await tx.affiliate.update({ where: { id: input.affiliateId }, data: { managerId: input.managerId } });
    await tx.affiliateManagerChange.create({
      data: {
        affiliateId: input.affiliateId,
        fromManagerId: a.managerId,
        toManagerId: input.managerId,
        changedById: input.actorId,
      },
    });
    return { ok: true, changed: true };
  });
}

// ─── Groups and tags (ADM-5) ─────────────────────────────────────────

/**
 * Moves a partner into a group (or out, with null). A group with its own payment cycle sets the
 * partner's payment frequency; a plan assigned to the group applies through plan resolution.
 */
export async function setPartnerGroup(db: Db, affiliateId: string, groupId: string | null) {
  const group = groupId
    ? await db.partnerGroup.findUnique({
        where: { id: groupId },
        select: { id: true, paymentFrequency: true },
      })
    : null;
  if (groupId && !group) return { ok: false as const, error: 'Group not found' };
  await db.affiliate.update({
    where: { id: affiliateId },
    data: {
      partnerGroupId: group?.id ?? null,
      ...(group?.paymentFrequency && { paymentFrequency: group.paymentFrequency }),
    },
  });
  return { ok: true as const };
}

export const tagsInput = z.object({ tags: z.array(z.string().max(64)).max(50) });

export function cleanTags(raw: string[]): { tags: string[] } | { error: string } {
  const { tags, invalid } = normaliseTags(raw);
  if (invalid.length) return { error: `Not a valid tag: ${invalid[0]}` };
  if (tags.length > 20) return { error: 'At most 20 tags' };
  return { tags };
}

// ─── Partners grid (ADM-1) ───────────────────────────────────────────

export const KPI_COLUMNS = ['clicks', 'leads', 'customers', 'revenueCents', 'earningsCents'] as const;
export type KpiColumn = (typeof KPI_COLUMNS)[number];
const SORTS = ['name', 'createdAt', 'lastLogin', 'status', 'risk', ...KPI_COLUMNS] as const;

const csv = (v: unknown) =>
  typeof v === 'string' && v.trim()
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

/** Users who have not chosen a password yet: partners staff invited (sign-ups always set one) */
export const NO_PASSWORD_YET = {
  accounts: { none: { providerId: 'credential', password: { not: null } } },
} satisfies Prisma.UserWhereInput;

export const partnersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.preprocess(csv, z.array(z.enum([...PARTNER_STATUSES, 'INACTIVE'])).optional()),
  /** A manager's user ID, or "none" for partners without one */
  manager: z.string().max(40).optional(),
  /** A group ID, or "none" */
  group: z.string().max(40).optional(),
  /** A business unit ID (ROL-4), with every unit below it; or "none" */
  unit: z.string().max(40).optional(),
  tag: z.string().trim().toLowerCase().max(32).optional(),
  /** Fraud risk levels (FRD-4), e.g. "MEDIUM,HIGH" */
  risk: z.preprocess(csv, z.array(z.enum(['LOW', 'MEDIUM', 'HIGH'])).optional()),
  /** Compliance states (ONB-4), e.g. "ACTION_NEEDED,IN_REVIEW" */
  compliance: z.preprocess(csv, z.array(z.enum(['COMPLETE', 'ACTION_NEEDED', 'IN_REVIEW'])).optional()),
  country: countryCode.optional(),
  joinedFrom: z.coerce.date().optional(),
  joinedTo: z.coerce.date().optional(),
  /** "1": only partners who have not chosen a password yet (invited by staff, not signed in) */
  invited: z.enum(['1']).optional(),
  /**
   * A sign-up answer (6.69, 4.56): `traffic:<source>`, `volume:<expected sales>` or
   * `q:<question id>:<answer>` for a question with choices
   */
  answer: z.string().trim().max(400).optional(),
  sort: z.enum(SORTS).default('createdAt'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(50),
});
/** `unitIds`: the unit chosen and the units below it, worked out by the route */
export type PartnersQuery = z.infer<typeof partnersQuery> & { unitIds?: string[] };

export function partnersWhere(q: PartnersQuery, brandId?: string): Prisma.AffiliateWhereInput {
  const and: Prisma.AffiliateWhereInput[] = [];
  if (brandId) and.push({ brandId });
  if (q.q) {
    const text = { contains: q.q, mode: 'insensitive' as const };
    and.push({
      OR: [
        { user: { name: text } },
        { user: { email: text } },
        { referralCode: text },
        { companyName: text },
      ],
    });
  }
  if (q.status?.length) and.push({ status: { in: q.status as UserStatus[] } });
  if (q.manager) and.push({ managerId: q.manager === 'none' ? null : q.manager });
  if (q.group) and.push({ partnerGroupId: q.group === 'none' ? null : q.group });
  if (q.unit) and.push({ businessUnitId: q.unit === 'none' ? null : { in: q.unitIds ?? [q.unit] } });
  if (q.tag) and.push({ tags: { has: q.tag } });
  if (q.risk?.length) and.push({ riskLevel: { in: q.risk } });
  if (q.compliance?.length) and.push({ complianceState: { in: q.compliance } });
  if (q.country) and.push({ country: q.country });
  if (q.invited) and.push({ user: NO_PASSWORD_YET });
  if (q.answer) and.push(answerWhere(q.answer));
  if (q.joinedFrom || q.joinedTo)
    and.push({
      createdAt: {
        ...(q.joinedFrom && { gte: q.joinedFrom }),
        // The "to" date is inclusive: everything before the next midnight
        ...(q.joinedTo && { lt: new Date(q.joinedTo.getTime() + 86_400_000) }),
      },
    });
  return and.length ? { AND: and } : {};
}

const ROW_SELECT = {
  id: true,
  referralCode: true,
  companyName: true,
  country: true,
  tags: true,
  createdAt: true,
  approvedAt: true,
  statusReason: true,
  paymentFrequency: true,
  riskScore: true,
  riskLevel: true,
  trustLevel: true,
  complianceState: true,
  compliancePaymentsHeld: true,
  status: true,
  user: { select: { id: true, name: true, email: true, lastLogin: true } },
  partnerGroup: { select: { id: true, name: true } },
  manager: { select: { id: true, name: true } },
  phone: true,
  website: true,
  socialLinks: true,
  trafficSources: true,
  expectedVolume: true,
  applicationAnswers: true,
} satisfies Prisma.AffiliateSelect;

/** The partners with one sign-up answer; nobody when it is not one */
function answerWhere(raw: string): Prisma.AffiliateWhereInput {
  const [kind, ...rest] = raw.split(':');
  if (kind === 'traffic' && rest.length) return { trafficSources: { has: rest.join(':') } };
  if (kind === 'volume' && rest.length) return { expectedVolume: rest.join(':') };
  if (kind === 'q' && rest.length >= 2) {
    const [questionId, ...v] = rest;
    const value = v.join(':');
    // A choice is kept as text, several choices as a list of text
    return {
      OR: [
        { applicationAnswers: { array_contains: [{ questionId, value }] } },
        { applicationAnswers: { array_contains: [{ questionId, value: [value] }] } },
      ],
    };
  }
  return { id: { in: [] } };
}

/** Stored answers as [{ questionId, label, value }], each value as text */
export function answersOf(raw: unknown): { questionId: string; label: string; value: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a) => {
    if (!a || typeof a !== 'object') return [];
    const { questionId, label, value } = a as { questionId?: unknown; label?: unknown; value?: unknown };
    if (typeof questionId !== 'string') return [];
    const text = Array.isArray(value) ? value.map(String).join('; ') : value == null ? '' : String(value);
    return text ? [{ questionId, label: typeof label === 'string' ? label : '', value: text }] : [];
  });
}

export type PartnerRow = ReturnType<typeof rowView>;

function rowView(a: Prisma.AffiliateGetPayload<{ select: typeof ROW_SELECT }>, stats?: PartnerStats) {
  return {
    id: a.id,
    userId: a.user.id,
    name: a.user.name,
    email: a.user.email,
    status: a.status,
    statusReason: a.statusReason,
    referralCode: a.referralCode,
    company: a.companyName,
    country: a.country,
    tags: a.tags,
    group: a.partnerGroup,
    manager: a.manager,
    joinedAt: a.createdAt,
    approvedAt: a.approvedAt,
    lastLogin: a.user.lastLogin,
    paymentFrequency: a.paymentFrequency,
    risk: { score: a.riskScore, level: a.riskLevel, trust: a.trustLevel },
    compliance: { state: a.complianceState, paymentsHeld: a.compliancePaymentsHeld },
    // What they gave when they applied (4.56)
    signup: {
      phone: a.phone,
      website: a.website,
      socialLinks: a.socialLinks,
      trafficSources: a.trafficSources,
      expectedVolume: a.expectedVolume,
      answers: answersOf(a.applicationAnswers),
    },
    stats: stats ?? { clicks: 0, leads: 0, customers: 0, revenueCents: 0, earningsCents: 0 },
  };
}

/**
 * One page of the partners grid. Sorting by a KPI column ranks every matching partner, so the
 * totals are worked out for all of them first; other sorts page in the database.
 */
export async function listPartners(
  db: Db,
  q: PartnersQuery,
  opts: { all?: boolean; ids?: string[] | null } = {},
) {
  // Staff data scope (ROL-3): only the partners the caller may see
  const where = opts.ids ? { AND: [partnersWhere(q), { id: { in: opts.ids } }] } : partnersWhere(q);
  const total = await db.affiliate.count({ where });
  const skip = opts.all ? 0 : (q.page - 1) * q.pageSize;
  const take = opts.all ? undefined : q.pageSize;
  const kpi = (KPI_COLUMNS as readonly string[]).includes(q.sort);
  if (kpi) {
    const ids = (await db.affiliate.findMany({ where, select: { id: true } })).map((a) => a.id);
    const stats = await partnerStats(db, ids);
    const key = q.sort as KpiColumn;
    const sign = q.dir === 'asc' ? 1 : -1;
    ids.sort(
      (x, y) => sign * ((stats.get(x)?.[key] ?? 0) - (stats.get(y)?.[key] ?? 0)) || x.localeCompare(y),
    );
    const pageIds = take === undefined ? ids : ids.slice(skip, skip + take);
    const rows = await db.affiliate.findMany({ where: { id: { in: pageIds } }, select: ROW_SELECT });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      total,
      rows: pageIds.flatMap((id) => {
        const r = byId.get(id);
        return r ? [rowView(r, stats.get(id))] : [];
      }),
    };
  }
  const orderBy: Prisma.AffiliateOrderByWithRelationInput[] =
    q.sort === 'name'
      ? [{ user: { name: q.dir } }]
      : q.sort === 'lastLogin'
        ? [{ user: { lastLogin: { sort: q.dir, nulls: 'last' } } }]
        : q.sort === 'status'
          ? [{ status: q.dir }]
          : q.sort === 'risk'
            ? [{ riskScore: q.dir }]
            : [{ createdAt: q.dir }];
  const rows = await db.affiliate.findMany({
    where,
    select: ROW_SELECT,
    orderBy: [...orderBy, { id: 'asc' }],
    skip,
    take,
  });
  const stats = await partnerStats(
    db,
    rows.map((r) => r.id),
  );
  return { total, rows: rows.map((r) => rowView(r, stats.get(r.id))) };
}

/**
 * Counts for the grid's status tabs and the approval queue, ignoring the status filter; INVITED:
 * partners who have not chosen a password yet (any status).
 */
export async function statusCounts(db: Db, q: PartnersQuery) {
  const base = partnersWhere({ ...q, status: undefined, invited: undefined });
  const statuses = [...PARTNER_STATUSES, 'INACTIVE'] as const;
  const [invited, ...counts] = await Promise.all([
    db.affiliate.count({ where: { AND: [base, { user: NO_PASSWORD_YET }] } }),
    ...statuses.map((status) => db.affiliate.count({ where: { AND: [base, { status }] } })),
  ]);
  return {
    ...(Object.fromEntries(statuses.map((s, i) => [s, counts[i]])) as Record<StoredStatus, number>),
    INVITED: invited,
  };
}

// ─── Saved views ─────────────────────────────────────────────────────

export const SAVED_VIEW_SCOPES = ['partners', 'traders', 'reports'] as const;
export const savedViewInput = z.object({
  scope: z.enum(SAVED_VIEW_SCOPES),
  name: z.string().trim().min(1, 'Enter a name').max(80),
  config: z
    .record(z.string(), z.unknown())
    .refine((c) => JSON.stringify(c).length <= 4000, 'The view is too large'),
});

// ─── Emails on status changes ────────────────────────────────────────

/** Tells the partner about a status change (@fb/mail templates). Failures are logged, never thrown. */
export async function emailStatusChange(result: StatusChangeResult, to: PartnerStatus) {
  const { notifyStatusChange } = await import('./notify');
  await notifyStatusChange(result, to);
}

/**
 * A person signs in once and is a partner of each brand they joined, approved by each on its own
 * (ROL-4). Their sign-in is active while any of those accounts is; otherwise it follows the account
 * that just changed (with one brand: the same as that account). Returns the sign-in's status.
 */
export async function syncSignIn(
  tx: Prisma.TransactionClient,
  userId: string,
  changedTo: UserStatus,
): Promise<UserStatus> {
  // Across brands on purpose: the sign-in is shared by all of them
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT status::text AS status FROM affiliates WHERE user_id = ${userId}`;
  const status: UserStatus = rows.some((r) => r.status === 'ACTIVE') ? 'ACTIVE' : changedTo;
  await tx.user.update({ where: { id: userId }, data: { status } });
  return status;
}
