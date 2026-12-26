/**
 * A partner's compliance (SPEC ONB-2, ONB-4, ONB-6, ONB-7, BEY-19): which profile applies, what
 * it asks for, and how far the partner has got. The rules are in @fb/shared/compliance; this
 * module loads the rows.
 *
 * Profiles: staff can set one on the partner; otherwise the profile whose countries include the
 * partner's country, otherwise the brand's default. The result is stored on the partner
 * (`complianceState`, `compliancePaymentsHeld`) for the queue, filters and the dashboard, and
 * worked out again whenever something changes and once a day (documents expire). Payments and
 * the agreement gate always check it live.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import {
  type AgreementVersionInput,
  type ComplianceResult,
  evaluateCompliance,
  type ItemType,
  type PartnerTypeKey,
} from '@fb/shared/compliance';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

const DAY = 86_400_000;

export interface ResolvedProfile {
  id: string;
  name: string;
  blockSignups: boolean;
  /** How it was chosen */
  via: 'staff' | 'country' | 'default';
}

/** The profile for a country (or the one staff set), or null when the brand has none. */
export async function resolveProfile(
  db: Db,
  brandId: string,
  country: string | null | undefined,
  overrideId?: string | null,
): Promise<ResolvedProfile | null> {
  const select = { id: true, name: true, blockSignups: true } as const;
  if (overrideId) {
    const p = await db.complianceProfile.findFirst({ where: { id: overrideId, brandId }, select });
    if (p) return { ...p, via: 'staff' };
  }
  if (country) {
    const p = await db.complianceProfile.findFirst({
      where: { brandId, countries: { has: country.toUpperCase() } },
      orderBy: { createdAt: 'asc' },
      select,
    });
    if (p) return { ...p, via: 'country' };
  }
  const d = await db.complianceProfile.findFirst({ where: { brandId, isDefault: true }, select });
  return d ? { ...d, via: 'default' } : null;
}

/** The newest published version of each agreement, with its title (and text when asked). */
export async function currentAgreementVersions(
  db: Db,
  agreementIds: string[],
  withBody = false,
): Promise<(AgreementVersionInput & { body?: string; changes: string | null })[]> {
  if (!agreementIds.length) return [];
  const rows = await db.agreementVersion.findMany({
    where: { agreementId: { in: agreementIds }, publishedAt: { not: null } },
    orderBy: [{ agreementId: 'asc' }, { version: 'desc' }],
    distinct: ['agreementId'],
    select: {
      id: true,
      agreementId: true,
      version: true,
      requireReacceptance: true,
      publishedAt: true,
      changes: true,
      body: withBody,
      agreement: { select: { title: true } },
    },
  });
  // The newest version of each that asked partners to accept again (older acceptances lapse)
  const lapses = await db.agreementVersion.groupBy({
    by: ['agreementId'],
    where: { agreementId: { in: agreementIds }, publishedAt: { not: null }, requireReacceptance: true },
    _max: { version: true },
  });
  const acceptFrom = new Map(lapses.map((l) => [l.agreementId, l._max.version ?? 1]));
  return rows.map((r) => ({
    id: r.id,
    agreementId: r.agreementId,
    version: r.version,
    title: r.agreement.title,
    requireReacceptance: r.requireReacceptance,
    publishedAt: r.publishedAt as Date,
    changes: r.changes,
    acceptFrom: acceptFrom.get(r.agreementId) ?? 1,
    ...(withBody && { body: (r as { body?: string }).body }),
  }));
}

/** The requirements of a profile as the evaluator takes them. */
async function requirementsOf(db: Db, profileId: string) {
  return db.complianceRequirement.findMany({
    where: { profileId },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      type: true,
      label: true,
      instructions: true,
      appliesTo: true,
      required: true,
      holdsPayments: true,
      taxForm: true,
      validDays: true,
      sortOrder: true,
      agreementId: true,
    },
  });
}

/**
 * What an applicant from `country` must accept when they apply (ONB-2): the newest published
 * version of every required agreement of their profile, with the text. `blocked` when the
 * profile refuses applications (ONB-6).
 */
export async function applicationAgreements(
  db: Db,
  brandId: string,
  country: string | null,
  partnerType: PartnerTypeKey,
): Promise<{
  profile: ResolvedProfile | null;
  blocked: boolean;
  agreements: { versionId: string; agreementId: string; title: string; version: number; body: string }[];
}> {
  const profile = await resolveProfile(db, brandId, country);
  if (!profile) return { profile, blocked: false, agreements: [] };
  const reqs = (await requirementsOf(db, profile.id)).filter(
    (r) =>
      r.type === 'AGREEMENT' && r.required && r.agreementId && (!r.appliesTo || r.appliesTo === partnerType),
  );
  const versions = await currentAgreementVersions(
    db,
    [...new Set(reqs.map((r) => r.agreementId as string))],
    true,
  );
  return {
    profile,
    blocked: profile.blockSignups,
    agreements: versions.map((v) => ({
      versionId: v.id,
      agreementId: v.agreementId,
      title: v.title,
      version: v.version,
      body: v.body ?? '',
    })),
  };
}

export interface PartnerCompliance extends ComplianceResult {
  profile: ResolvedProfile | null;
  partnerType: PartnerTypeKey;
  country: string | null;
}

/** Works out a partner's compliance now. */
export async function loadCompliance(
  db: Db,
  affiliateId: string,
  opts: { now?: Date } = {},
): Promise<PartnerCompliance> {
  const now = opts.now ?? new Date();
  const a = await db.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { brandId: true, country: true, partnerType: true, complianceProfileId: true },
  });
  const profile = await resolveProfile(db, a.brandId, a.country, a.complianceProfileId);
  const requirements = profile ? await requirementsOf(db, profile.id) : [];
  const agreementIds = [...new Set(requirements.flatMap((r) => (r.agreementId ? [r.agreementId] : [])))];
  // One after another: this often runs inside a payment's transaction (one connection)
  const currentVersions = await currentAgreementVersions(db, agreementIds);
  const accepted = await (agreementIds.length
    ? db.agreementAcceptance.findMany({
        where: { affiliateId, version: { agreementId: { in: agreementIds } } },
        select: { versionId: true, version: { select: { agreementId: true, version: true } } },
      })
    : Promise.resolve([]));
  const documents = await db.complianceDocument.findMany({
    where: { affiliateId, status: { not: 'REPLACED' } },
    orderBy: { createdAt: 'desc' },
    take: 200,
    select: {
      id: true,
      requirementId: true,
      type: true,
      taxForm: true,
      status: true,
      expiresAt: true,
      reviewNote: true,
      createdAt: true,
      fileName: true,
    },
  });
  // The newest identity check (an approved one wins), when the profile asks for one
  const identityCheck = requirements.some((r) => r.type === 'IDENTITY_CHECK')
    ? await newestIdentityCheck(db, affiliateId, a.partnerType)
    : null;
  const result = evaluateCompliance({
    identityCheck,
    partnerType: a.partnerType,
    country: a.country,
    requirements: requirements.map((r) => ({ ...r, type: r.type as ItemType })),
    currentVersions,
    accepted: accepted.map((x) => ({
      versionId: x.versionId,
      agreementId: x.version.agreementId,
      version: x.version.version,
    })),
    documents: documents.map((d) => ({ ...d, type: d.type as ItemType })),
    now,
  });
  return { ...result, profile, partnerType: a.partnerType, country: a.country };
}

/**
 * A partner's newest identity check as what they are now, a person or a company (an approved one
 * wins over a newer one).
 */
export async function newestIdentityCheck(
  db: Db,
  affiliateId: string,
  partnerType: 'INDIVIDUAL' | 'COMPANY',
) {
  const rows = await db.identityCheck.findMany({
    where: { affiliateId, partnerType },
    orderBy: { updatedAt: 'desc' },
    take: 10,
    select: { status: true, partnerMessage: true, startedAt: true, submittedAt: true, completedAt: true },
  });
  return rows.find((r) => r.status === 'APPROVED') ?? rows[0] ?? null;
}

/** Works out a partner's compliance and stores the state on them. */
export async function refreshCompliance(
  db: Db,
  affiliateId: string,
  opts: { now?: Date } = {},
): Promise<PartnerCompliance> {
  const now = opts.now ?? new Date();
  const c = await loadCompliance(db, affiliateId, { now });
  await db.affiliate.update({
    where: { id: affiliateId },
    data: { complianceState: c.state, compliancePaymentsHeld: c.paymentsHeld, complianceUpdatedAt: now },
  });
  return c;
}

/** Refreshes every partner of a brand (after a profile or agreement change), in batches. */
export async function refreshBrandCompliance(
  prisma: PrismaClient,
  brandId: string,
  opts: { now?: Date } = {},
): Promise<number> {
  // Marks them stale so the worker finishes the job if this request is cut short
  const { count } = await prisma.affiliate.updateMany({
    where: { brandId },
    data: { complianceUpdatedAt: null },
  });
  await refreshStaleCompliance(prisma, { ...opts, batch: Math.min(count, 2000) });
  return count;
}

/**
 * The worker's daily pass: partners never worked out, or not in the last day (documents expire
 * with time). Returns how many were done.
 */
export async function refreshStaleCompliance(
  prisma: PrismaClient,
  opts: { now?: Date; batch?: number } = {},
): Promise<number> {
  const now = opts.now ?? new Date();
  const stale = await prisma.affiliate.findMany({
    where: {
      OR: [{ complianceUpdatedAt: null }, { complianceUpdatedAt: { lt: new Date(now.getTime() - DAY) } }],
    },
    orderBy: { complianceUpdatedAt: { sort: 'asc', nulls: 'first' } },
    select: { id: true },
    take: opts.batch ?? 200,
  });
  for (const a of stale) await refreshCompliance(prisma, a.id, { now });
  return stale.length;
}

/**
 * Approved documents that expire within `days` and whose partner has not been told yet. The
 * worker emails each partner once (`expiryWarnedAt`).
 */
export async function documentsExpiringSoon(
  prisma: PrismaClient,
  opts: { now?: Date; days?: number; take?: number } = {},
) {
  const now = opts.now ?? new Date();
  return prisma.complianceDocument.findMany({
    where: {
      status: 'APPROVED',
      expiryWarnedAt: null,
      expiresAt: { gt: now, lte: new Date(now.getTime() + (opts.days ?? 30) * DAY) },
    },
    orderBy: { expiresAt: 'asc' },
    take: opts.take ?? 100,
    select: {
      id: true,
      type: true,
      taxForm: true,
      expiresAt: true,
      affiliateId: true,
      requirement: { select: { label: true } },
      affiliate: { select: { userId: true, user: { select: { email: true, name: true } } } },
    },
  });
}

/**
 * The agreements the partner must accept before using the portal (ONB-2, ONB-7): required by
 * their profile, published, and not accepted in this version (or any version, when the newest
 * was published without re-acceptance). A light check, made on every portal request.
 */
export async function agreementsDue(db: Db, affiliateId: string): Promise<string[]> {
  const a = await db.affiliate.findUnique({
    where: { id: affiliateId },
    select: { brandId: true, country: true, partnerType: true, complianceProfileId: true },
  });
  if (!a) return [];
  const profile = await resolveProfile(db, a.brandId, a.country, a.complianceProfileId);
  if (!profile) return [];
  const reqs = await db.complianceRequirement.findMany({
    where: {
      profileId: profile.id,
      type: 'AGREEMENT',
      required: true,
      agreementId: { not: null },
      OR: [{ appliesTo: null }, { appliesTo: a.partnerType }],
    },
    select: { agreementId: true },
  });
  const ids = [...new Set(reqs.map((r) => r.agreementId as string))];
  if (!ids.length) return [];
  const current = await currentAgreementVersions(db, ids);
  const accepted = await db.agreementAcceptance.findMany({
    where: { affiliateId, version: { agreementId: { in: ids } } },
    select: { versionId: true, version: { select: { agreementId: true, version: true } } },
  });
  return current
    .filter((v) => {
      if (accepted.some((x) => x.versionId === v.id)) return false;
      const mine = accepted
        .filter((x) => x.version.agreementId === v.agreementId)
        .map((x) => x.version.version);
      return Math.max(0, ...mine) < (v.acceptFrom ?? 1);
    })
    .map((v) => v.id);
}

/**
 * For seed data and tests only: makes a partner compliant with their profile as it stands, by
 * accepting the current agreements and recording an approved placeholder for each document
 * (no file is stored). Real partners go through the portal and the review queue.
 */
export async function markCompliant(db: Db, affiliateId: string): Promise<PartnerCompliance> {
  const c = await loadCompliance(db, affiliateId);
  const now = new Date();
  for (const i of c.items) {
    if (i.status === 'OK' || i.status === 'EXPIRING') continue;
    if (i.type === 'AGREEMENT') {
      if (i.agreement)
        await db.agreementAcceptance.upsert({
          where: { affiliateId_versionId: { affiliateId, versionId: i.agreement.versionId } },
          create: { affiliateId, versionId: i.agreement.versionId, ipPrefix: 'seed' },
          update: {},
        });
      continue;
    }
    if (i.type === 'IDENTITY_CHECK') {
      // An approved check with a placeholder provider account (switched off, never used)
      const a = await db.affiliate.findUniqueOrThrow({
        where: { id: affiliateId },
        select: { brandId: true },
      });
      const name = 'Placeholder for seed data or tests';
      const account =
        (await db.identityProviderAccount.findFirst({ where: { brandId: a.brandId, name } })) ??
        (await db.identityProviderAccount.create({
          data: { brandId: a.brandId, provider: 'sumsub', name, environment: 'SIMULATOR', status: 'PAUSED' },
        }));
      await db.identityCheck.upsert({
        where: {
          affiliateId_providerId_partnerType: {
            affiliateId,
            providerId: account.id,
            partnerType: c.partnerType,
          },
        },
        create: {
          brandId: a.brandId,
          affiliateId,
          providerId: account.id,
          provider: 'sumsub',
          partnerType: c.partnerType,
          levelName: 'placeholder',
          status: 'APPROVED',
          completedAt: now,
          staffNote: name,
        },
        update: { status: 'APPROVED', completedAt: now },
      });
      continue;
    }
    await db.complianceDocument.create({
      data: {
        affiliateId,
        requirementId: i.requirementId,
        type: i.type,
        taxForm: i.taxForm,
        fileName: 'placeholder.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 0,
        sha256: '0'.repeat(64),
        storageKey: 'placeholder',
        status: 'APPROVED',
        reviewedAt: now,
        reviewNote: 'Placeholder for seed data or tests',
      },
    });
  }
  return refreshCompliance(db, affiliateId);
}
