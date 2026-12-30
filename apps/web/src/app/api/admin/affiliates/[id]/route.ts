import { refreshCompliance } from '@fb/engine';
import {
  normalisePhone,
  normaliseTelegram,
  PARTNER_STATUS_MOVES,
  type StoredStatus,
} from '@fb/shared/partners';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { unitDepths } from '@/lib/brand-admin';
import { planHeadline } from '@/lib/commission-rate';
import { deletePartnerDocuments } from '@/lib/compliance';
import { optionalCountry } from '@/lib/country-input';
import { partnerStats } from '@/lib/partner-stats';
import {
  changePartnerStatus,
  cleanTags,
  emailStatusChange,
  managerCandidates,
  setPartnerGroup,
  setPartnerManager,
  statusChangeInput,
} from '@/lib/partners';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('affiliates');

/**
 * One partner for the admin profile page (SPEC ADM-3): profile and details, status with its
 * history, manager with its history, tags and group, totals, the plan in force, balance, payout
 * accounts and postbacks. The other tabs load their own data.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const affiliate = await prisma.affiliate.findUnique({
    where: { id },
    include: {
      user: {
        select: {
          name: true,
          email: true,
          status: true,
          createdAt: true,
          lastLogin: true,
          twoFactorEnabled: true,
        },
      },
      partnerGroup: { select: { id: true, name: true } },
      manager: { select: { id: true, name: true, email: true } },
      payoutAccounts: {
        select: {
          id: true,
          label: true,
          preview: true,
          isDefault: true,
          holdUntil: true,
          createdAt: true,
          currency: true,
          verifiedAt: true,
          splitPercent: true,
        },
        orderBy: { createdAt: 'asc' },
      },
      statusChanges: {
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          fromStatus: true,
          toStatus: true,
          reason: true,
          createdAt: true,
          changedBy: { select: { name: true } },
        },
      },
      managerChanges: {
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          createdAt: true,
          fromManager: { select: { name: true } },
          toManager: { select: { name: true } },
          changedBy: { select: { name: true } },
        },
      },
    },
  });
  if (!affiliate) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const { balanceSummary, resolvePlan } = await import('@fb/engine');
  const now = new Date();
  const [stats, plan, balance, postbacks, managers, groups] = await Promise.all([
    partnerStats(prisma, [id]).then((m) => m.get(id)),
    resolvePlan(prisma, affiliate.brandId, {
      campaignId: null,
      affiliateId: id,
      partnerGroupId: affiliate.partnerGroupId,
      country: affiliate.country,
      at: now,
      acquiredAt: now,
    }),
    balanceSummary(prisma, id, now),
    prisma.postback.groupBy({ by: ['isActive'], where: { affiliateId: id }, _count: { _all: true } }),
    managerCandidates(prisma),
    prisma.partnerGroup.findMany({
      where: { brandId: affiliate.brandId },
      select: { id: true, name: true, paymentFrequency: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  // The brand's business units (ROL-4), for the unit the partner belongs to
  const unitRows = await prisma.businessUnit.findMany({
    select: { id: true, parentId: true, name: true, sortOrder: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  const depths = unitDepths(unitRows);
  const units: { id: string; name: string; depth: number }[] = [];
  const walk = (parent: string | null) => {
    for (const u of unitRows.filter((x) => x.parentId === parent)) {
      units.push({ id: u.id, name: u.name, depth: depths.get(u.id) ?? 0 });
      walk(u.id);
    }
  };
  walk(null);
  const status = affiliate.status as StoredStatus;
  return NextResponse.json({
    partner: {
      id: affiliate.id,
      name: affiliate.user.name,
      email: affiliate.user.email,
      status,
      statusReason: affiliate.statusReason,
      statusMoves: PARTNER_STATUS_MOVES[status] ?? [],
      referralCode: affiliate.referralCode,
      group: affiliate.partnerGroup,
      manager: affiliate.manager,
      businessUnitId: affiliate.businessUnitId,
      tags: affiliate.tags,
      risk: { level: affiliate.riskLevel, score: affiliate.riskScore, trust: affiliate.trustLevel },
      compliance: { state: affiliate.complianceState, paymentsHeld: affiliate.compliancePaymentsHeld },
      country: affiliate.country,
      companyName: affiliate.companyName,
      phone: affiliate.phone,
      telegram: affiliate.telegram,
      website: affiliate.website,
      address: affiliate.address,
      taxId: affiliate.taxId,
      paymentFrequency: affiliate.paymentFrequency,
      createdAt: affiliate.createdAt,
      approvedAt: affiliate.approvedAt,
      lastLogin: affiliate.user.lastLogin,
      twoFactorEnabled: affiliate.user.twoFactorEnabled,
    },
    statusHistory: affiliate.statusChanges.map((c) => ({ ...c, changedBy: c.changedBy?.name ?? null })),
    managerHistory: affiliate.managerChanges.map((c) => ({
      id: c.id,
      createdAt: c.createdAt,
      from: c.fromManager?.name ?? null,
      to: c.toManager?.name ?? null,
      changedBy: c.changedBy?.name ?? null,
    })),
    stats,
    plan: plan
      ? { id: plan.plan.id, name: plan.plan.name, headline: planHeadline(plan.plan), via: plan.level }
      : null,
    balance,
    payoutAccounts: affiliate.payoutAccounts.map(({ verifiedAt, ...a }) => ({
      ...a,
      heldUntil: a.holdUntil,
      confirmed: verifiedAt != null,
    })),
    options: {
      managers,
      groups,
      units,
      // The phone field's first country code when the partner has no number (Partners page setting)
      phoneCountry:
        (
          await prisma.brand.findUnique({
            where: { id: affiliate.brandId },
            select: { defaultPhoneCountry: true },
          })
        )?.defaultPhoneCountry ?? 'AE',
    },
    postbacks: {
      shareAmounts: affiliate.postbackAmounts,
      active: postbacks.find((p) => p.isActive)?._count._all ?? 0,
      paused: postbacks.find((p) => !p.isActive)?._count._all ?? 0,
    },
  });
}

/** Changes the partner's status (SPEC ADM-2): `{ status, reason }`. Suspending, rejecting and terminating need a reason. */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.approve');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = statusChangeInput.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const actorId = request.headers.get('x-user-id')!;
  const result = await changePartnerStatus(prisma, {
    affiliateId: id,
    to: parsed.data.status,
    reason: parsed.data.reason,
    actorId,
  });
  if (!result.ok)
    return NextResponse.json(
      { error: result.error },
      { status: result.error === 'Partner not found' ? 404 : 409 },
    );
  await logAuditAction({
    request,
    actorId,
    action: 'PARTNER_STATUS_CHANGED',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: { from: result.from, to: parsed.data.status, reason: parsed.data.reason ?? null },
  });
  await emailStatusChange(result, parsed.data.status);
  return NextResponse.json({ ok: true, status: parsed.data.status });
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable()
    .optional();

const detailsInput = z
  .object({
    name: z.string().trim().min(2, 'Enter the name').max(100).optional(),
    companyName: optionalText(200),
    country: optionalCountry.optional(),
    phone: optionalText(32),
    telegram: optionalText(64),
    website: optionalText(512),
    address: optionalText(512),
    taxId: optionalText(64),
    paymentFrequency: z.enum(['MONTHLY', 'WEEKLY', 'ADHOC']).optional(),
    tags: z.array(z.string().max(64)).max(50).optional(),
    groupId: z.string().max(40).nullable().optional(),
    managerId: z.string().max(40).nullable().optional(),
    businessUnitId: z.string().max(40).nullable().optional(),
  })
  .strict();

/**
 * Edits the partner (SPEC ADM-3 Details, ADM-4, ADM-5): contact and company details, payment
 * frequency, tags, group and manager. Only the fields sent are changed; each change is audit-logged.
 */
export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = detailsInput.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { name, tags, groupId, managerId, ...rest } = parsed.data;
  const actorId = request.headers.get('x-user-id')!;
  const affiliate = await prisma.affiliate.findUnique({
    where: { id },
    select: { userId: true, country: true },
  });
  if (!affiliate) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });

  if (rest.phone) {
    const p = normalisePhone(rest.phone);
    if (!p)
      return NextResponse.json(
        { error: 'Enter the phone number in international form, e.g. +44 20 7946 0000' },
        { status: 400 },
      );
    rest.phone = p;
  }
  if (rest.telegram) {
    const t = normaliseTelegram(rest.telegram);
    if (!t) return NextResponse.json({ error: 'Enter a Telegram username, e.g. @name' }, { status: 400 });
    rest.telegram = t;
  }
  if (rest.website && !/^https?:\/\/[^\s]+$/i.test(rest.website))
    return NextResponse.json({ error: 'The website must start with https:// or http://' }, { status: 400 });
  let cleanedTags: string[] | undefined;
  if (tags) {
    const t = cleanTags(tags);
    if ('error' in t) return NextResponse.json({ error: t.error }, { status: 400 });
    cleanedTags = t.tags;
  }

  if (managerId !== undefined) {
    const r = await setPartnerManager(prisma, { affiliateId: id, managerId, actorId });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  }
  if (groupId !== undefined) {
    const r = await setPartnerGroup(prisma, id, groupId);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  }
  // A unit of this brand (ROL-4); the brand guard keeps other brands' units out of reach
  if (rest.businessUnitId && !(await prisma.businessUnit.count({ where: { id: rest.businessUnitId } })))
    return NextResponse.json({ error: 'Choose a business unit of this brand' }, { status: 400 });
  if (name) await prisma.user.update({ where: { id: affiliate.userId }, data: { name } });
  if (Object.keys(rest).length || cleanedTags)
    await prisma.affiliate.update({
      where: { id },
      data: { ...rest, ...(cleanedTags && { tags: cleanedTags }) },
    });
  // The country picks the compliance profile (ONB-6)
  const countryChanged = rest.country !== undefined && rest.country !== affiliate.country;
  if (countryChanged) await refreshCompliance(prisma, id);

  await logAuditAction({
    request,
    actorId,
    action: 'PARTNER_UPDATED',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: {
      fields: Object.keys(parsed.data),
      ...(managerId !== undefined && { managerId }),
      ...(groupId !== undefined && { groupId }),
      ...(cleanedTags && { tags: cleanedTags }),
      ...(countryChanged && { country: { from: affiliate.country, to: rest.country } }),
    },
  });
  return NextResponse.json({ ok: true });
}

// Delete affiliate
export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;

  try {
    const params = await context.params;
    const outside = await denyOutOfScope(request, params.id);
    if (outside) return outside;
    // Get affiliate to find userId
    const affiliate = await prisma.affiliate.findUnique({
      where: { id: params.id },
      include: { user: true },
    });

    if (!affiliate) {
      return NextResponse.json({ error: 'Affiliate not found' }, { status: 404 });
    }

    // Their compliance documents and stored files first (ONB-4)
    await deletePartnerDocuments(affiliate.id);
    // Delete user (will cascade delete affiliate due to Prisma schema)
    await prisma.user.delete({
      where: { id: affiliate.userId },
    });

    await logAuditAction({
      request,
      actorId: staffContext(request)?.userId ?? null,
      action: 'partner.deleted',
      objectType: 'affiliate',
      objectId: params.id,
      payload: { email: affiliate.user.email, referralCode: affiliate.referralCode },
    });

    return NextResponse.json({
      success: true,
      message: 'Affiliate deleted successfully',
    });
  } catch (error) {
    log.error('Delete affiliate error', error);
    return NextResponse.json({ error: 'Failed to delete affiliate' }, { status: 500 });
  }
}
