/**
 * Countries (SPEC SET-3): for every country, whether traders from it earn partners anything, its
 * region, the default plan for partners there, and the compliance profile that decides whether
 * partners from it may apply (set on Compliance). GET: settings.view; partner and trader counts
 * cover the caller's data scope. PATCH: settings.manage, several countries at once (audited).
 * Default plans are set through plan assignments (target country or region; plans.manage).
 */
import { countryOptions, isCountry } from '@fb/shared/countries';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'settings.view');
  if (denied) return denied;
  const ids = await visibleAffiliateIds(request);
  const now = new Date();
  const inForce = { effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] };
  const [settings, regions, profiles, partners, traders, countryPlans, regionPlans, plans] =
    await Promise.all([
      prisma.countrySetting.findMany({ where: { brandId: brandNow() } }),
      prisma.region.findMany({
        where: { brandId: brandNow() },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, _count: { select: { countries: true } } },
      }),
      prisma.complianceProfile.findMany({
        where: { brandId: brandNow() },
        select: { id: true, name: true, countries: true, isDefault: true, blockSignups: true },
      }),
      prisma.affiliate.groupBy({
        by: ['country'],
        where: { brandId: brandNow(), country: { not: null }, ...(ids && { id: { in: ids } }) },
        _count: { _all: true },
      }),
      prisma.trader.groupBy({
        by: ['country'],
        where: {
          brandId: brandNow(),
          country: { not: null },
          ...(ids && { affiliateId: { in: ids } }),
        },
        _count: { _all: true },
      }),
      prisma.planAssignment.findMany({
        where: { country: { not: null }, plan: { brandId: brandNow() }, ...inForce },
        select: { id: true, country: true, effectiveFrom: true, plan: { select: { id: true, name: true } } },
      }),
      prisma.planAssignment.findMany({
        where: { regionId: { not: null }, plan: { brandId: brandNow() }, ...inForce },
        select: { id: true, regionId: true, effectiveFrom: true, plan: { select: { id: true, name: true } } },
      }),
      can(request, 'plans.view')
        ? prisma.commissionPlan.findMany({
            where: { brandId: brandNow(), status: 'ACTIVE' },
            orderBy: { name: 'asc' },
            select: { id: true, name: true },
          })
        : [],
    ]);
  const byCode = new Map(settings.map((s) => [s.country, s]));
  const fallback = profiles.find((p) => p.isDefault) ?? null;
  const profileOf = (c: string) => profiles.find((p) => p.countries.includes(c)) ?? fallback;
  const n = (rows: { country: string | null; _count: { _all: number } }[], c: string) =>
    rows.find((r) => r.country === c)?._count._all ?? 0;
  const plan = (a: (typeof countryPlans)[number] | (typeof regionPlans)[number] | undefined) =>
    a ? { assignmentId: a.id, planId: a.plan.id, name: a.plan.name, since: a.effectiveFrom } : null;

  return NextResponse.json({
    countries: countryOptions().map(({ code, name }) => {
      const s = byCode.get(code);
      const profile = profileOf(code);
      return {
        code,
        name,
        tradersBlocked: s?.tradersBlocked ?? false,
        regionId: s?.regionId ?? null,
        note: s?.note ?? null,
        partners: n(partners, code),
        traders: n(traders, code),
        defaultPlan: plan(countryPlans.find((a) => a.country === code)),
        profile: profile ? { id: profile.id, name: profile.name, blockSignups: profile.blockSignups } : null,
      };
    }),
    regions: regions.map((r) => ({
      id: r.id,
      name: r.name,
      countries: r._count.countries,
      defaultPlan: plan(regionPlans.find((a) => a.regionId === r.id)),
    })),
    plans,
    can: { manage: can(request, 'settings.manage'), plans: can(request, 'plans.manage') },
  });
}

const update = z
  .object({
    countries: z.array(z.string()).min(1, 'Choose at least one country').max(300),
    tradersBlocked: z.boolean().optional(),
    regionId: z.string().max(40).nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict()
  .refine(
    (v) => v.tradersBlocked !== undefined || v.regionId !== undefined || v.note !== undefined,
    'Nothing to change',
  );

export async function PATCH(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = update.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const codes = [...new Set(parsed.data.countries.map((c) => c.trim().toUpperCase()))];
  const bad = codes.find((c) => !isCountry(c));
  if (bad) return NextResponse.json({ error: `Not a country code: ${bad}` }, { status: 400 });
  const { tradersBlocked, regionId, note } = parsed.data;
  if (
    regionId &&
    !(await prisma.region.findFirst({
      where: { id: regionId, brandId: brandNow() },
      select: { id: true },
    }))
  )
    return NextResponse.json({ error: 'Region not found' }, { status: 404 });
  const actorId = staffContext(request)?.userId ?? null;
  const before = await prisma.countrySetting.findMany({
    where: { brandId: brandNow(), country: { in: codes } },
    select: { country: true, tradersBlocked: true, regionId: true },
  });
  const data = {
    ...(tradersBlocked !== undefined && { tradersBlocked }),
    ...(regionId !== undefined && { regionId }),
    ...(note !== undefined && { note: note || null }),
    updatedById: actorId,
  };
  await prisma.$transaction(
    codes.map((country) =>
      prisma.countrySetting.upsert({
        where: { brandId_country: { brandId: brandNow(), country } },
        create: { brandId: brandNow(), country, ...data },
        update: data,
      }),
    ),
  );
  await logAuditAction({
    request,
    actorId: actorId ?? 'unknown',
    action: 'countries.updated',
    objectType: 'SETTINGS',
    objectId: 'countries',
    payload: {
      countries: codes,
      ...(tradersBlocked !== undefined && { tradersBlocked }),
      ...(regionId !== undefined && { regionId }),
      ...(note !== undefined && { note: !!note }),
      before: before.map((b) => ({
        country: b.country,
        tradersBlocked: b.tradersBlocked,
        regionId: b.regionId,
      })),
    },
  });
  return NextResponse.json({ ok: true, changed: codes.length });
}
