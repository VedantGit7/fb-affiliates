/**
 * Staff set-up of compliance (ONB-6, BEY-6, BEY-19): profiles and their requirements, checked
 * before they are saved.
 */
import { refreshBrandCompliance } from '@fb/engine';
import { countryName, ITEM_TYPES, isCountry, TAX_FORM_SETTINGS } from '@fb/shared/compliance';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { countryList } from './country-input';
import { prisma } from './prisma';

export const requirementInput = z.object({
  id: z.string().max(40).optional(),
  type: z.enum(ITEM_TYPES as [string, ...string[]]),
  agreementId: z.string().max(40).nullable().optional(),
  label: z.string().trim().min(1, 'Give every item a name').max(120),
  instructions: z.string().trim().max(1000).nullable().optional(),
  appliesTo: z.enum(['INDIVIDUAL', 'COMPANY']).nullable().optional(),
  required: z.boolean().default(true),
  holdsPayments: z.boolean().default(true),
  taxForm: z
    .enum(TAX_FORM_SETTINGS as [string, ...string[]])
    .nullable()
    .optional(),
  validDays: z
    .number()
    .int()
    .min(1, 'Valid for at least 1 day')
    .max(3650, 'Valid for at most 3650 days')
    .nullable()
    .optional(),
});

export const profileInput = z.object({
  name: z.string().trim().min(2, 'Name the profile').max(80),
  description: z.string().trim().max(500).nullable().optional(),
  countries: countryList.default([]),
  isDefault: z.boolean().default(false),
  blockSignups: z.boolean().default(false),
  requirements: z.array(requirementInput).max(30, 'At most 30 items in a profile').default([]),
});
export type ProfileInput = z.infer<typeof profileInput>;

/** Checks a profile against the others; returns the first problem in words, or null. */
export async function checkProfile(input: ProfileInput, selfId: string | null): Promise<string | null> {
  const bad = input.countries.find((c) => !isCountry(c));
  if (bad) return `“${bad}” is not a country code`;
  const others = await prisma.complianceProfile.findMany({
    where: { brandId: brandNow(), ...(selfId && { id: { not: selfId } }) },
    select: { name: true, countries: true },
  });
  for (const c of input.countries)
    for (const o of others)
      if (o.countries.includes(c)) return `${countryName(c)} is already in the profile “${o.name}”`;
  if (input.isDefault && input.blockSignups)
    return 'The default profile cannot refuse applications: list the countries to refuse in their own profile';
  for (const r of input.requirements) {
    if (r.type === 'AGREEMENT') {
      if (!r.agreementId) return `“${r.label}”: choose the agreement`;
      const a = await prisma.agreement.findFirst({ where: { id: r.agreementId, brandId: brandNow() } });
      if (!a) return `“${r.label}”: the agreement no longer exists`;
    }
  }
  const agreements = input.requirements.filter((r) => r.type === 'AGREEMENT').map((r) => r.agreementId);
  if (new Set(agreements).size !== agreements.length) return 'Each agreement can be listed once';
  return null;
}

/** Saves a profile and its requirements (items kept by id keep their documents). */
export async function saveProfile(input: ProfileInput, id: string | null): Promise<string> {
  const countries = [...new Set(input.countries)].sort();
  const profileId = await prisma.$transaction(async (tx) => {
    if (input.isDefault)
      await tx.complianceProfile.updateMany({
        where: { brandId: brandNow(), isDefault: true, ...(id && { id: { not: id } }) },
        data: { isDefault: false },
      });
    const data = {
      name: input.name,
      description: input.description || null,
      countries,
      isDefault: input.isDefault,
      blockSignups: input.blockSignups,
    };
    const p = id
      ? await tx.complianceProfile.update({ where: { id }, data, select: { id: true } })
      : await tx.complianceProfile.create({
          data: { brandId: brandNow(), ...data },
          select: { id: true },
        });
    const existing = await tx.complianceRequirement.findMany({
      where: { profileId: p.id },
      select: { id: true },
    });
    const keep = new Set(input.requirements.flatMap((r) => (r.id ? [r.id] : [])));
    await tx.complianceRequirement.deleteMany({
      where: { profileId: p.id, id: { in: existing.map((e) => e.id).filter((x) => !keep.has(x)) } },
    });
    for (const [i, r] of input.requirements.entries()) {
      const row = {
        type: r.type as (typeof ITEM_TYPES)[number],
        agreementId: r.type === 'AGREEMENT' ? (r.agreementId ?? null) : null,
        label: r.label,
        instructions: r.instructions || null,
        appliesTo: r.appliesTo ?? null,
        required: r.required,
        holdsPayments: r.holdsPayments,
        taxForm: r.type === 'TAX_FORM' ? (r.taxForm ?? 'AUTO') : null,
        validDays: r.type !== 'AGREEMENT' && r.type !== 'TAX_FORM' ? (r.validDays ?? null) : null,
        sortOrder: i,
      };
      if (r.id && existing.some((e) => e.id === r.id))
        await tx.complianceRequirement.update({ where: { id: r.id }, data: row });
      else await tx.complianceRequirement.create({ data: { ...row, profileId: p.id } });
    }
    return p.id;
  });
  await refreshBrandCompliance(prisma, brandNow());
  return profileId;
}

/** Profiles with their requirements, default first. */
export async function listProfiles() {
  const rows = await prisma.complianceProfile.findMany({
    where: { brandId: brandNow() },
    orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      description: true,
      countries: true,
      isDefault: true,
      blockSignups: true,
      updatedAt: true,
      requirements: {
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          type: true,
          agreementId: true,
          label: true,
          instructions: true,
          appliesTo: true,
          required: true,
          holdsPayments: true,
          taxForm: true,
          validDays: true,
        },
      },
      _count: { select: { affiliates: true } },
    },
  });
  // How many partners each profile covers (by country or set by staff)
  const counts = await prisma.$queryRaw<{ profile_id: string; n: bigint }[]>`
    SELECT COALESCE(a.compliance_profile_id,
             (SELECT p.id FROM compliance_profiles p
               WHERE p.brand_id = a.brand_id AND a.country IS NOT NULL AND a.country = ANY(p.countries)
               ORDER BY p.created_at LIMIT 1),
             (SELECT p.id FROM compliance_profiles p WHERE p.brand_id = a.brand_id AND p.is_default LIMIT 1)) AS profile_id,
           COUNT(*) AS n
    FROM affiliates a WHERE a.brand_id = ${brandNow()}
    GROUP BY 1`;
  return rows.map((r) => ({
    ...r,
    updatedAt: r.updatedAt.toISOString(),
    partners: Number(counts.find((c) => c.profile_id === r.id)?.n ?? 0),
    setByStaff: r._count.affiliates,
  }));
}
