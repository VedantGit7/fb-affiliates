/**
 * Identity checks through a provider (SPEC ONB-5): Sumsub first, behind @fb/identity. A partner
 * whose compliance profile asks for an identity check opens a link to the provider's own page;
 * the provider's webhooks (and the worker, in case one is lost) bring the result back. An approved
 * check sets the partner's verified name for the payee lock (FIN-8) and counts as the profile's
 * identity check item; the checked country is compared with the one the partner gave.
 */
import type { IdentityCheck, IdentityProviderAccount, Prisma, PrismaClient } from '@fb/db';
import { type CheckResult, type IdentityContext, identityProvider, levelFor } from '@fb/identity';
import { decryptJson } from '@fb/shared/secret-box';
import { refreshCompliance } from './compliance';
import { setVerifiedName } from './payee';

export const identityCredentialsContext = (id: string) => `identity_provider:${id}`;

const MIN = 60_000;
const DAY = 86_400_000;
/** A link not used is asked about for this long */
const STARTED_FOR_MS = 7 * DAY;

export function identityLiveAllowed(): boolean {
  return process.env.IDENTITY_ALLOW_LIVE === 'true';
}

function pendingEveryMs(): number {
  const s = Number(process.env.IDENTITY_CHECK_SECONDS ?? 600);
  return (Number.isFinite(s) && s >= 5 ? s : 600) * 1000;
}

export function identityContext(
  account: Pick<
    IdentityProviderAccount,
    'id' | 'environment' | 'baseUrl' | 'credentialsEncrypted' | 'settings'
  >,
  opts: { fetch?: typeof fetch; now?: () => Date } = {},
): IdentityContext {
  return {
    environment: account.environment,
    baseUrl: account.baseUrl,
    credentials: account.credentialsEncrypted
      ? decryptJson<Record<string, string>>(
          account.credentialsEncrypted,
          identityCredentialsContext(account.id),
        )
      : {},
    settings: (account.settings ?? {}) as Record<string, unknown>,
    fetch: opts.fetch,
    now: opts.now,
  };
}

/** The account partners are checked with: the newest one switched on (live only if allowed). */
export async function activeIdentityAccount(
  db: Pick<PrismaClient, 'identityProviderAccount'>,
  brandId: string,
): Promise<IdentityProviderAccount | null> {
  return db.identityProviderAccount.findFirst({
    where: {
      brandId,
      status: 'ACTIVE',
      ...(!identityLiveAllowed() && { environment: { not: 'LIVE' } }),
    },
    orderBy: { updatedAt: 'desc' },
  });
}

export class IdentityCheckError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
    this.name = 'IdentityCheckError';
  }
}

/**
 * Our id for an applicant at the provider. A partner checked as a person and later as a company
 * is two applicants, so the person's approval never answers for the company.
 */
export const identityUserId = (affiliateId: string, partnerType: 'INDIVIDUAL' | 'COMPANY') =>
  `${affiliateId}-${partnerType.toLowerCase()}`;

export function readIdentityUserId(id: string) {
  const m = /^(.+)-(individual|company)$/.exec(id);
  return m
    ? {
        affiliateId: m[1] as string,
        partnerType: m[2] === 'company' ? ('COMPANY' as const) : ('INDIVIDUAL' as const),
      }
    : null;
}

/**
 * Makes a link to the provider's page for the partner (one applicant per partner and type, so
 * a new link carries on where they left off). Refused when they are verified or being checked.
 */
export async function startIdentityCheck(
  prisma: PrismaClient,
  affiliateId: string,
  opts: { returnUrl?: string; now?: Date; fetch?: typeof fetch } = {},
): Promise<{ url: string; check: IdentityCheck }> {
  const now = opts.now ?? new Date();
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { brandId: true, partnerType: true, user: { select: { email: true } } },
  });
  const account = await activeIdentityAccount(prisma, a.brandId);
  if (!account)
    throw new IdentityCheckError('Identity checks are not available yet. Please try again later.');
  const def = identityProvider(account.provider);
  if (!def) throw new IdentityCheckError('Identity checks are not available yet. Please try again later.');
  const levelName = levelFor(def, (account.settings ?? {}) as Record<string, unknown>, a.partnerType);
  const { partnerType } = a;
  const key = { affiliateId_providerId_partnerType: { affiliateId, providerId: account.id, partnerType } };
  const existing = await prisma.identityCheck.findUnique({ where: key });
  if (existing?.status === 'APPROVED') throw new IdentityCheckError('Your identity is already verified.');
  if (existing?.status === 'PENDING')
    throw new IdentityCheckError('Your documents are being checked. We will let you know the result.');
  if (existing?.status === 'REJECTED')
    throw new IdentityCheckError('Your identity check was not accepted. Please contact us.');
  const { url, applicantId } = await def.start(
    identityContext(account, { fetch: opts.fetch, now: () => now }),
    {
      externalUserId: identityUserId(affiliateId, partnerType),
      levelName,
      email: a.user.email,
      returnUrl: opts.returnUrl,
    },
  );
  const check = await prisma.identityCheck.upsert({
    where: key,
    create: {
      brandId: a.brandId,
      affiliateId,
      providerId: account.id,
      provider: account.provider,
      partnerType,
      levelName,
      applicantId,
      startedAt: now,
      nextCheckAt: new Date(now.getTime() + 30 * MIN),
    },
    update: {
      levelName,
      ...(applicantId && { applicantId }),
      nextCheckAt: new Date(now.getTime() + 30 * MIN),
    },
  });
  return { url, check };
}

export interface IdentityRefresh {
  checkId: string;
  affiliateId: string;
  provider: string;
  before: IdentityCheck['status'];
  status: IdentityCheck['status'];
  changed: boolean;
  /** Set when this refresh approved the check and set the partner's verified name */
  verifiedName: string | null;
  /** The checked document's country, when it is not the country the partner gave */
  countryMismatch: { given: string; checked: string } | null;
  partnerMessage: string | null;
}

const FINAL: IdentityCheck['status'][] = ['APPROVED', 'RETRY', 'REJECTED'];

/** Asks the provider where a check stands and stores it; an approval sets the verified name. */
export async function refreshIdentityCheck(
  prisma: PrismaClient,
  checkId: string,
  opts: { now?: Date; fetch?: typeof fetch; result?: CheckResult } = {},
): Promise<IdentityRefresh> {
  const now = opts.now ?? new Date();
  const check = await prisma.identityCheck.findUniqueOrThrow({
    where: { id: checkId },
    include: { providerAccount: true, affiliate: { select: { country: true, partnerType: true } } },
  });
  const def = identityProvider(check.provider);
  if (!def) throw new Error(`Unknown identity provider ${check.provider}`);
  const r =
    opts.result ??
    (await def.check(identityContext(check.providerAccount, { fetch: opts.fetch, now: () => now }), {
      externalUserId: identityUserId(check.affiliateId, check.partnerType),
      applicantId: check.applicantId,
    }));
  const changed = r.status !== check.status;
  const nextCheckAt =
    r.status === 'PENDING'
      ? new Date(now.getTime() + pendingEveryMs())
      : r.status === 'STARTED' && now.getTime() - check.startedAt.getTime() < STARTED_FOR_MS
        ? new Date(now.getTime() + 30 * MIN)
        : null;
  const data: Prisma.IdentityCheckUpdateInput = {
    status: r.status,
    ...(r.applicantId && { applicantId: r.applicantId }),
    providerStatus: r.providerStatus,
    rejectLabels: r.rejectLabels,
    partnerMessage: r.partnerMessage,
    staffNote: r.staffNote,
    verifiedName: r.name,
    verifiedCountry: r.country,
    submittedAt: r.submittedAt ?? check.submittedAt,
    ...(changed && FINAL.includes(r.status) && { completedAt: now }),
    ...(changed && !FINAL.includes(r.status) && { completedAt: null }),
    lastCheckedAt: now,
    nextCheckAt,
  };
  await prisma.identityCheck.update({ where: { id: check.id }, data });

  let verifiedName: string | null = null;
  // A late answer about what they no longer are (a person, now a company) sets no name
  if (r.status === 'APPROVED' && changed && r.name && check.partnerType === check.affiliate.partnerType) {
    await setVerifiedName(prisma, check.affiliateId, r.name, { source: check.provider, now });
    verifiedName = r.name;
  }
  if (changed) await refreshCompliance(prisma, check.affiliateId, { now });
  const given = check.affiliate.country;
  return {
    checkId: check.id,
    affiliateId: check.affiliateId,
    provider: check.provider,
    before: check.status,
    status: r.status,
    changed,
    verifiedName,
    countryMismatch:
      r.status === 'APPROVED' && r.country && given && r.country !== given
        ? { given, checked: r.country }
        : null,
    partnerMessage: r.partnerMessage,
  };
}

/**
 * A provider's webhook: checked against the webhook secret of each of that provider's accounts,
 * then the check it names is read back from the provider (the webhook body is not trusted for
 * the result). Returns null when no account's secret matches.
 */
export async function identityWebhook(
  prisma: PrismaClient,
  provider: string,
  rawBody: string,
  headers: Headers,
  opts: { now?: Date; fetch?: typeof fetch } = {},
): Promise<{ refreshed: IdentityRefresh | null; event: string | null } | null> {
  const def = identityProvider(provider);
  if (!def) return null;
  const accounts = await prisma.identityProviderAccount.findMany({ where: { provider } });
  const account = accounts.find((a) => {
    try {
      return def.verifyWebhook(identityContext(a), rawBody, headers);
    } catch {
      return false;
    }
  });
  if (!account) return null;
  const event = def.parseWebhook(rawBody);
  if (!event) return { refreshed: null, event: null };
  const who = event.externalUserId ? readIdentityUserId(event.externalUserId) : null;
  if (!who && !event.applicantId) return { refreshed: null, event: event.type };
  const check = await prisma.identityCheck.findFirst({
    where: {
      providerId: account.id,
      OR: [...(event.applicantId ? [{ applicantId: event.applicantId }] : []), ...(who ? [who] : [])],
    },
    orderBy: { updatedAt: 'desc' },
  });
  if (!check) return { refreshed: null, event: event.type };
  return { refreshed: await refreshIdentityCheck(prisma, check.id, opts), event: event.type };
}

/** The worker's pass: checks waiting on the partner or the provider whose time has come. */
export async function runIdentityChecks(
  prisma: PrismaClient,
  opts: { now?: Date; limit?: number; fetch?: typeof fetch } = {},
): Promise<{ results: IdentityRefresh[]; failed: number; errors: string[] }> {
  const now = opts.now ?? new Date();
  const due = await prisma.identityCheck.findMany({
    where: { status: { in: ['STARTED', 'PENDING'] }, nextCheckAt: { lte: now } },
    orderBy: { nextCheckAt: 'asc' },
    take: opts.limit ?? 50,
    select: { id: true },
  });
  const results: IdentityRefresh[] = [];
  let failed = 0;
  const errors: string[] = [];
  for (const c of due) {
    try {
      results.push(await refreshIdentityCheck(prisma, c.id, { now, fetch: opts.fetch }));
    } catch (e) {
      failed++;
      errors.push(`check ${c.id}: ${e instanceof Error ? e.message : e}`.slice(0, 300));
      await prisma.identityCheck.update({
        where: { id: c.id },
        data: { lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + 15 * MIN) },
      });
    }
  }
  return { results, failed, errors };
}
