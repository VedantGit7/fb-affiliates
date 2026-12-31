import type { Prisma } from '@fb/db';
import { autoPlaceBinary, refreshCompliance, setMaster, TreeError } from '@fb/engine';
import { STATE_LABEL } from '@fb/shared/compliance';
import { normaliseCountry } from '@fb/shared/countries';
import { cleanCode, codeProblem } from '@fb/shared/coupons';
import { normalisePhone, normaliseTelegram, PARTNER_STATUS_LABELS } from '@fb/shared/partners';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { subtree, unitDepths } from '@/lib/brand-admin';
import { brandNow } from '@/lib/brand-context';
import { codeTaken } from '@/lib/coupons';
import { toCsv } from '@/lib/csv';
import { currentBrandId } from '@/lib/current-brand';
import { offeredLanguages } from '@/lib/languages';
import { notifySubAddedByStaff } from '@/lib/notify';
import { answerColumns, answerFilters } from '@/lib/partner-answers';
import { invitationLinks, sendPartnerInvitation } from '@/lib/partner-invitation';
import {
  cleanTags,
  listPartners,
  managerCandidates,
  type PartnersQuery,
  partnersQuery,
  statusCounts,
} from '@/lib/partners';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { generateReferralCode } from '@/lib/users';
import { affiliateCreateSchema } from '@/lib/validations';

const log = logger('affiliates');

/**
 * The partners grid (SPEC ADM-1): search and filters, sorting (KPI columns too), paging, counts
 * per status for the tabs and the approval queue, and a CSV export of every matching partner
 * (`?format=csv`, audit-logged).
 */
export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const parsed = partnersQuery.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid filter' }, { status: 400 });
  const q: PartnersQuery = parsed.data;
  // Business units (ROL-4): a unit counts with every unit below it
  const unitRows = await prisma.businessUnit.findMany({
    select: { id: true, parentId: true, name: true, sortOrder: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  if (q.unit && q.unit !== 'none') q.unitIds = [...subtree(unitRows, q.unit)];
  const depths = unitDepths(unitRows);
  const units: { id: string; name: string; depth: number }[] = [];
  const walk = (parent: string | null) => {
    for (const u of unitRows.filter((x) => x.parentId === parent)) {
      units.push({ id: u.id, name: u.name, depth: depths.get(u.id) ?? 0 });
      walk(u.id);
    }
  };
  walk(null);

  if (request.nextUrl.searchParams.get('format') === 'csv') {
    const { rows } = await listPartners(prisma, q, { all: true, ids: await visibleAffiliateIds(request) });
    const cents = (c: number) => (c / 100).toFixed(2);
    // What they gave when they applied (4.56): the built-in fields, then one column per question
    // (those no partner here answered are left out)
    const signup = await answerColumns();
    const answered = new Set(rows.flatMap((r) => r.signup.answers.map((a) => a.questionId)));
    const questions = signup.questions.filter((c) => answered.has(c.id));
    const field = (r: (typeof rows)[number], key: (typeof signup.fields)[number]['key']) => {
      const v = r.signup[key];
      return Array.isArray(v) ? v.join('; ') : (v ?? '');
    };
    const body = toCsv(
      [
        'Name',
        'Email',
        'Company',
        'Code',
        'Status',
        'Group',
        'Manager',
        'Tags',
        'Country',
        'Joined',
        'Last sign-in',
        'Clicks',
        'Leads',
        'Customers',
        'Net sales (USD)',
        'Commission (USD)',
        'Risk level',
        'Risk score',
        'Trust level',
        'Compliance',
        'Payments held for compliance',
        ...signup.fields.map((f) => f.header),
        ...questions.map((c) => c.header),
      ],
      rows.map((r) => [
        r.name,
        r.email,
        r.company ?? '',
        r.referralCode,
        PARTNER_STATUS_LABELS[r.status as keyof typeof PARTNER_STATUS_LABELS] ?? r.status,
        r.group?.name ?? '',
        r.manager?.name ?? '',
        r.tags.join('; '),
        r.country ?? '',
        r.joinedAt.toISOString().slice(0, 10),
        r.lastLogin?.toISOString().slice(0, 10) ?? '',
        r.stats.clicks,
        r.stats.leads,
        r.stats.customers,
        cents(r.stats.revenueCents),
        cents(r.stats.earningsCents),
        r.risk.level,
        r.risk.score,
        r.risk.trust,
        STATE_LABEL[r.compliance.state],
        r.compliance.paymentsHeld ? 'Yes' : 'No',
        ...signup.fields.map((f) => field(r, f.key)),
        ...questions.map((c) => r.signup.answers.find((a) => a.questionId === c.id)?.value ?? ''),
      ]),
    );
    await logAuditAction({
      request,
      actorId: request.headers.get('x-user-id')!,
      action: 'PARTNERS_EXPORTED',
      objectType: 'AFFILIATE',
      objectId: 'LIST',
      payload: { count: rows.length, filters: { ...q, page: undefined, pageSize: undefined } },
    });
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="partners-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const [list, counts, managers, groups, tags, answers] = await Promise.all([
    listPartners(prisma, q, { ids: await visibleAffiliateIds(request) }),
    statusCounts(prisma, q),
    managerCandidates(prisma),
    prisma.partnerGroup.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.$queryRaw<{ tag: string; n: bigint }[]>`
      SELECT tag, COUNT(*) AS n FROM affiliates, unnest(tags) AS tag WHERE brand_id = ${brandNow()} GROUP BY tag ORDER BY tag`,
    answerFilters(),
  ]);
  // The Invited tab shows when each was invited and until when their link works
  const links = q.invited ? await invitationLinks(list.rows.map((r) => r.userId)) : null;
  return NextResponse.json({
    ...list,
    ...(links && {
      invitations: Object.fromEntries(list.rows.map((r) => [r.id, links.get(r.userId) ?? null])),
    }),
    page: q.page,
    pageSize: q.pageSize,
    counts,
    managers,
    groups,
    units,
    tags: tags.map((t) => ({ tag: t.tag, count: Number(t.n) })),
    /** The sign-up answers the list can filter on (4.56) */
    answers,
  });
}

/**
 * Adds a partner by hand (ADM-1). The account is active straight away and the partner is emailed a
 * link to choose their own password: staff never see or set it (step 2.1 replaced Refferq's
 * "temporary password shown once"). With `masterId` they are added as a sub-affiliate under that
 * partner in the same step, as if they had joined through the master's sub link (placed in the
 * binary tree too when the programme does that), and the master gets a notice in their portal.
 * Optional: `phone` in international form; `planId`, a plan of their own from today or `planFrom`
 * (plans.manage); country, company, Telegram, group, manager and tags as on the Details tab;
 * `locale`, the language of the invitation and their portal; and `promoCode`, a promo code of
 * their own from the start (promo.manage; 6.70).
 */
export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const actor = staffContext(request);

  const parsed = affiliateCreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', details: parsed.error.issues }, { status: 400 });
  }
  const { name, masterId, planId } = parsed.data;
  const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
  const email = parsed.data.email.toLowerCase().trim();
  const phone = parsed.data.phone ? normalisePhone(parsed.data.phone) : null;
  if (parsed.data.phone && !phone)
    return NextResponse.json(
      { error: 'Enter the phone number with its country code, for example +44 7946 000000' },
      { status: 400 },
    );
  // A plan of their own needs the right to assign plans, and an active plan of this brand
  if (planId) {
    const cannot = requirePermission(request, 'plans.manage');
    if (cannot) return cannot;
  }
  const plan = planId
    ? await prisma.commissionPlan.findFirst({
        where: { id: planId, brandId: brandNow(), status: 'ACTIVE' },
        select: { id: true, name: true },
      })
    : null;
  if (planId && !plan) return NextResponse.json({ error: 'Choose an active plan' }, { status: 400 });
  // The plan starts now, or at the start of a later day (UTC)
  const today = new Date().toISOString().slice(0, 10);
  const { planFrom } = parsed.data;
  if (planFrom && (planFrom < today || Number.isNaN(Date.parse(`${planFrom}T00:00:00Z`))))
    return bad('The plan can start today or on a later day');
  const planStarts = planFrom && planFrom > today ? new Date(`${planFrom}T00:00:00Z`) : new Date();
  // A promo code of their own needs the right to make codes, and a code that is free
  const promo = parsed.data.promoCode
    ? { ...parsed.data.promoCode, code: cleanCode(parsed.data.promoCode.code) }
    : null;
  if (promo) {
    const cannot = requirePermission(request, 'promo.manage');
    if (cannot) return cannot;
    if (promo.discountType === 'PERCENTAGE' && promo.discountValue > 100)
      return bad('A percentage discount can be at most 100%');
    const wrong =
      codeProblem(promo.code, { minLength: 3, maxLength: 40, blockedWords: [] }, { staff: true }) ??
      (await codeTaken(prisma, promo.code));
    if (wrong) return bad(`Promo code: ${wrong}`);
  }

  // The other details, checked as the Details tab checks them
  const country = parsed.data.country ? normaliseCountry(parsed.data.country) : null;
  if (parsed.data.country && !country) return bad('Choose a country from the list');
  const telegram = parsed.data.telegram ? normaliseTelegram(parsed.data.telegram) : null;
  if (parsed.data.telegram && !telegram) return bad('Enter a Telegram username, e.g. @name');
  const companyName = parsed.data.companyName || null;
  let tags: string[] = [];
  if (parsed.data.tags?.length) {
    const t = cleanTags(parsed.data.tags);
    if ('error' in t) return bad(t.error);
    tags = t.tags;
  }
  const group = parsed.data.groupId
    ? await prisma.partnerGroup.findUnique({
        where: { id: parsed.data.groupId },
        select: { id: true, name: true, paymentFrequency: true },
      })
    : null;
  if (parsed.data.groupId && !group) return bad('Choose a group from the list');
  const manager = parsed.data.managerId
    ? ((await managerCandidates(prisma)).find((m) => m.id === parsed.data.managerId) ?? null)
    : null;
  if (parsed.data.managerId && !manager) return bad('Choose an active staff member who can see partners');
  const locale = parsed.data.locale || null;
  if (locale && locale !== 'en' && !(await offeredLanguages()).includes(locale as never))
    return bad('Choose a language the portal is offered in');
  // A master the caller may see (their data scope), of this brand (the client is brand-scoped)
  const master = masterId
    ? await prisma.affiliate.findUnique({
        where: { id: masterId },
        select: { id: true, referralCode: true },
      })
    : null;
  if (masterId && (!master || !inScope(await visibleAffiliateIds(request), master.id)))
    return NextResponse.json({ error: 'Choose a master from the list' }, { status: 400 });

  // A person who is already a partner of another brand joins this one with the same sign-in (ROL-4)
  const known = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      role: true,
      affiliates: { where: { brandId: currentBrandId(request) }, select: { id: true } },
    },
  });
  if (known && (known.role !== 'AFFILIATE' || known.affiliates.length)) {
    return NextResponse.json({ error: 'An account with this email already exists' }, { status: 409 });
  }

  let created: Awaited<ReturnType<typeof addPartner>>;
  try {
    created = await prisma.$transaction((tx) => addPartner(tx));
  } catch (e) {
    if (e instanceof TreeError) return NextResponse.json({ error: e.message }, { status: 409 });
    throw e;
  }
  const { affiliate, user } = created;
  // The country picks the compliance profile (ONB-6), as when staff set it on the Details tab
  if (country) await refreshCompliance(prisma, affiliate.id);
  async function addPartner(tx: Prisma.TransactionClient) {
    const user = known
      ? await tx.user.update({ where: { id: known.id }, data: { status: 'ACTIVE' } })
      : await tx.user.create({
          data: { email, name, role: 'AFFILIATE', status: 'ACTIVE', ...(locale && { locale }) },
        });
    const affiliate = await tx.affiliate.create({
      data: {
        userId: user.id,
        referralCode: generateReferralCode(name),
        payoutDetails: {},
        status: 'ACTIVE',
        approvedAt: new Date(),
        statusReason: 'Added by staff',
        phone,
        country,
        companyName,
        telegram,
        tags,
        managerId: manager?.id ?? null,
        partnerGroupId: group?.id ?? null,
        ...(group?.paymentFrequency && { paymentFrequency: group.paymentFrequency }),
      },
    });
    if (manager)
      await tx.affiliateManagerChange.create({
        data: {
          affiliateId: affiliate.id,
          fromManagerId: null,
          toManagerId: manager.id,
          changedById: actor?.userId ?? null,
        },
      });
    // A new partner has no plan of their own yet, so nothing to end first (see createPlanAssignment)
    if (plan)
      await tx.planAssignment.create({
        data: {
          planId: plan.id,
          affiliateId: affiliate.id,
          effectiveFrom: planStarts,
          createdById: actor?.userId ?? null,
        },
      });
    if (master) {
      await setMaster(tx, {
        affiliateId: affiliate.id,
        masterId: master.id,
        reason: 'Added by staff',
        by: actor?.userId ?? null,
        via: 'STAFF',
      });
      await autoPlaceBinary(tx, affiliate.id, master.id, new Date());
    }
    if (promo)
      await tx.coupon.create({
        data: {
          code: promo.code,
          discountType: promo.discountType,
          discountValue: promo.discountValue,
          currency: 'USD',
          affiliateId: affiliate.id,
          createdBy: actor?.userId ?? 'unknown',
          createdVia: 'STAFF',
        },
      });
    return { affiliate, user };
  }
  await logAuditAction({
    request,
    actorId: actor?.userId ?? null,
    action: 'partner.created',
    objectType: 'affiliate',
    objectId: affiliate.id,
    payload: {
      email,
      ...(phone && { phone }),
      ...(plan && { plan: plan.id, planName: plan.name, planFrom: planStarts.toISOString() }),
      ...(country && { country }),
      ...(companyName && { companyName }),
      ...(telegram && { telegram }),
      ...(tags.length && { tags }),
      ...(group && { groupId: group.id }),
      ...(manager && { managerId: manager.id }),
      ...(locale && { locale }),
      ...(master && { master: master.id, masterCode: master.referralCode }),
      ...(promo && { promoCode: promo.code }),
    },
  });
  if (master) await notifySubAddedByStaff(master.id, name);

  const result = {
    success: true,
    affiliate: {
      id: affiliate.id,
      userId: user.id,
      name: user.name,
      email: user.email,
      referralCode: affiliate.referralCode,
      createdAt: affiliate.createdAt,
      master: master?.referralCode ?? null,
      phone,
      plan: plan && { ...plan, from: planStarts },
      country,
      companyName,
      telegram,
      tags,
      group: group && { id: group.id, name: group.name },
      manager: manager && { id: manager.id, name: manager.name },
      locale: user.locale,
      promoCode: promo?.code ?? null,
    },
  };
  try {
    await sendPartnerInvitation({ id: user.id, email });
  } catch (error) {
    log.error('Partner invite email failed', error);
    return NextResponse.json(
      { ...result, warning: 'Partner added, but the invitation email could not be sent' },
      { status: 201 },
    );
  }
  return NextResponse.json({ ...result, invited: true }, { status: 201 });
}
