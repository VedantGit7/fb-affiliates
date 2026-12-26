/**
 * Partners' own tracking domains (BEY-9): proving a domain with its DNS record, and checking every
 * domain again by itself (step 4.1).
 *
 * - A new domain is looked up every half hour for a week, then once a day for a month, so the
 *   partner does not have to press "Check".
 * - An active domain is checked once a day: the tracker must answer on it. When it has not for a
 *   day, the partner gets an email. It stays active: turning it off is for staff. Where this server
 *   cannot reach the brand's own tracking domain either (a closed network), that proves nothing,
 *   and only the DNS record is looked at.
 */
import { promises as dns } from 'node:dns';
import type { PrismaClient } from '@fb/db';
import { sendSafeRequest } from '@fb/ingest';
import { queueEmail } from '@fb/mail';
import { domainVerifyName, domainVerifyValue } from '@fb/shared/marketing';

export interface TxtResolver {
  resolveTxt(name: string): Promise<string[][]>;
}
/** Does our tracker answer on this domain? */
export type ReachCheck = (domain: string) => Promise<boolean>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Looks for the partner's TXT record. Null: it is there; else why not. */
async function recordProblem(
  d: { domain: string; verifyToken: string },
  resolver: TxtResolver,
): Promise<string | null> {
  const name = domainVerifyName(d.domain);
  try {
    const records = (await resolver.resolveTxt(name)).map((r) => r.join(''));
    if (records.includes(domainVerifyValue(d.verifyToken))) return null;
    return records.length ? `The TXT record at ${name} does not match yet` : `No TXT record at ${name} yet`;
  } catch (e) {
    const code = (e as { code?: string }).code;
    return code === 'ENOTFOUND' || code === 'ENODATA'
      ? `No TXT record at ${name} yet`
      : 'The DNS lookup failed; try again in a few minutes';
  }
}

/**
 * Looks for the partner's TXT record. Found: the domain is ACTIVE. Not found: it stays as it is
 * (an ACTIVE domain whose record was removed stays active; staff can turn it off).
 */
export async function checkPartnerDomain(
  db: PrismaClient,
  id: string,
  resolver: TxtResolver = dns,
  now = new Date(),
): Promise<{ status: string; error: string | null }> {
  const d = await db.partnerDomain.findUniqueOrThrow({ where: { id } });
  if (d.status === 'DISABLED') return { status: d.status, error: 'Turned off by the programme' };
  const error = await recordProblem(d, resolver);
  const status = error ? d.status : 'ACTIVE';
  await db.partnerDomain.update({
    where: { id },
    data: {
      status,
      lastCheckAt: now,
      lastError: error,
      ...(!error && { failingSince: null, failureNotifiedAt: null }),
      ...(!error && !d.verifiedAt && { verifiedAt: now }),
    },
  });
  return { status, error };
}

const trackerAnswers: ReachCheck = async (domain) => {
  const r = await sendSafeRequest(
    { method: 'GET', url: `https://${domain}/health`, body: null, headers: {} },
    { timeoutMs: 8000 },
  );
  return r.ok && r.body.includes('"tracker"');
};

export interface DomainRun {
  checked: number;
  activated: number;
  failing: number;
}

export async function recheckPartnerDomains(
  db: PrismaClient,
  opts: {
    now?: Date;
    resolver?: TxtResolver;
    reach?: ReachCheck;
    limit?: number;
    /** Only these partners' (tests) */
    affiliateIds?: string[];
  } = {},
): Promise<DomainRun> {
  const now = opts.now ?? new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const notSince = (ms: number) => [{ lastCheckAt: null }, { lastCheckAt: { lt: ago(ms) } }];
  const resolver = opts.resolver ?? dns;
  const reach = opts.reach ?? trackerAnswers;
  const out: DomainRun = { checked: 0, activated: 0, failing: 0 };
  const due = await db.partnerDomain.findMany({
    where: {
      ...(opts.affiliateIds && { affiliateId: { in: opts.affiliateIds } }),
      OR: [
        { status: 'ACTIVE', failingSince: null, OR: notSince(DAY) },
        { status: 'ACTIVE', failingSince: { not: null }, OR: notSince(HOUR) },
        { status: 'PENDING', createdAt: { gte: ago(7 * DAY) }, OR: notSince(HOUR / 2) },
        { status: 'PENDING', createdAt: { gte: ago(30 * DAY) }, OR: notSince(DAY) },
      ],
    },
    orderBy: { lastCheckAt: { sort: 'asc', nulls: 'first' } },
    take: opts.limit ?? 20,
    include: {
      brand: { select: { trackingDomain: true } },
      affiliate: { select: { userId: true, user: { select: { name: true, email: true } } } },
    },
  });
  const ours = new Map<string, boolean>();
  const canReachOurs = async (domain: string | null) => {
    if (!domain) return false;
    const known = ours.get(domain) ?? (await reach(domain).catch(() => false));
    ours.set(domain, known);
    return known;
  };
  for (const d of due) {
    // Claimed, so two workers do not check (and write to the partner about) the same one
    const claimed = await db.partnerDomain.updateMany({
      where: { id: d.id, status: d.status, lastCheckAt: d.lastCheckAt },
      data: { lastCheckAt: now },
    });
    if (!claimed.count) continue;
    out.checked++;
    const tell = (kind: 'domain_active' | 'domain_failing', key: string) =>
      queueEmail(db, {
        kind,
        to: d.affiliate.user.email,
        userId: d.affiliate.userId,
        affiliateId: d.affiliateId,
        data: { name: d.affiliate.user.name, domain: d.domain },
        dedupeKey: `${kind}:${d.id}:${key}`,
        now,
      });

    if (d.status === 'PENDING') {
      const r = await checkPartnerDomain(db, d.id, resolver, now);
      if (r.status === 'ACTIVE') {
        out.activated++;
        await tell('domain_active', now.toISOString().slice(0, 10));
      }
      continue;
    }
    const works =
      (await reach(d.domain).catch(() => false)) ||
      (!(await canReachOurs(d.brand.trackingDomain)) && !(await recordProblem(d, resolver)));
    if (works) {
      await db.partnerDomain.update({
        where: { id: d.id },
        data: { lastError: null, failingSince: null, failureNotifiedAt: null },
      });
      continue;
    }
    out.failing++;
    const since = d.failingSince ?? now;
    const notify = !d.failureNotifiedAt && now.getTime() - since.getTime() >= DAY;
    await db.partnerDomain.update({
      where: { id: d.id },
      data: {
        failingSince: since,
        lastError: 'Our links do not open on this domain',
        ...(notify && { failureNotifiedAt: now }),
      },
    });
    if (notify) await tell('domain_failing', since.toISOString());
  }
  return out;
}
