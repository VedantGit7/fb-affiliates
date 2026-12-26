/**
 * Leads (LEAD-1, LEAD-2, LEAD-4): taking a partner's lead, forwarding it to the advertiser, the
 * advertiser's status updates, and erasing the visitor's details after the brand's set time.
 *
 * No lead is lost or sent twice when the advertiser's system fails half-way:
 * - A lead is stored, with its first send queued, before the partner hears "taken"; a partner who
 *   sends the same lead again with its own ID gets the same lead back.
 * - A send is claimed (SKIP LOCKED) and marked SENDING, with its try written down, before the
 *   request goes; two workers never send the same lead.
 * - When we cannot tell whether the advertiser got it (the answer timed out or the connection
 *   dropped after the whole request was sent, or the sender stopped half-way), it is sent again
 *   only if the advertiser ignores a lead ID it has already had (every request carries it, as the
 *   Idempotency-Key header). Otherwise the lead waits as UNCLEAR for staff to settle.
 * - Nothing is deleted: a lead that cannot be sent stays FAILED, with every try, for staff to send
 *   again.
 *
 * Names, emails, phones and the other fields are stored encrypted, and erased after the brand's
 * set time; duplicates are found by keyed hashes of the email and phone.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@fb/db';
import {
  type AnswerRule,
  type ConsentIn,
  checkConsent,
  checkLead,
  DEFAULT_MAPPING,
  DEFAULT_RETRIES,
  DEFAULT_SCHEDULE,
  type DuplicateRule,
  type HeaderRow,
  LEAD_REFUSALS,
  type LeadAuth,
  type LeadRefusal,
  type LeadRetries,
  type LeadSchedule,
  type MappingRow,
  mappedValues,
  mapStatus,
  nextOpen,
  type PhoneRule,
  RETENTION_DAYS,
  readAnswer,
  readDuplicateRule,
  readLeadFields,
  readLeadStatuses,
  renderBody,
  retryWait,
  type StatusMapRow,
} from '@fb/shared/leads';
import { needsAccess, readStatuses, textIn } from '@fb/shared/offers';
import { decryptJson, decryptSecret, encryptJson, encryptSecret } from '@fb/shared/secret-box';
import { dayStart, zonedNow } from '@fb/shared/time-zone';
import { routeLead, routeRefusal } from './lead-distribution';
import { type SendResult, sendSafeRequest } from './postbacks';

type Db = PrismaClient | Prisma.TransactionClient;

export const leadDataContext = (leadId: string) => `lead:${leadId}`;
export const leadSecretContext = (productId: string, kind: 'auth' | 'status') =>
  `lead_product:${productId}:${kind}`;
export const encryptLeadSecret = (productId: string, kind: 'auth' | 'status', secret: string) =>
  encryptSecret(secret, leadSecretContext(productId, kind));

/** A keyed hash, so a duplicate can be found without keeping the email or phone in clear */
export function leadHash(
  kind: 'email' | 'phone',
  value: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const key = env.LEAD_HASH_SECRET || env.IP_HASH_SECRET;
  if (!key) throw new Error('LEAD_HASH_SECRET (or IP_HASH_SECRET) is not set');
  return createHmac('sha256', key).update(`lead-${kind}:${value}`).digest('hex');
}

/** What the lead itself stores, encrypted */
interface LeadData {
  fields: Record<string, string>;
  consentText: string;
}

export async function leadSettings(db: Db, brandId: string) {
  const s = await db.leadSettings.findUnique({ where: { brandId } });
  const versions = await db.leadConsentText.findMany({
    where: { brandId },
    orderBy: { version: 'desc' },
    select: { version: true, texts: true },
  });
  return {
    fields: readLeadFields(s?.fields),
    statuses: readLeadStatuses(s?.statuses),
    retentionDays: s?.retentionDays ?? RETENTION_DAYS.default,
    consentMaxAgeHours: s?.consentMaxAgeHours ?? 24,
    consent: versions,
  };
}

// ─── Taking a lead (LEAD-1) ──────────────────────────────────────────

export interface LeadIn {
  /** The partner's own ID for the lead; sending it again gives back the same lead */
  partnerRef?: string | null;
  fields: Record<string, unknown>;
  consent?: ConsentIn | null;
  language?: string | null;
  subIds?: Partial<Record<'sub1' | 'sub2' | 'sub3' | 'sub4' | 'sub5', string>>;
}

export type TakeResult =
  | { taken: true; again: boolean; lead: { id: string; state: string; createdAt: Date } }
  | { taken: false; status: 404; message: string }
  | { taken: false; status: 422; leadId: string; reason: LeadRefusal; field?: string; message: string };

const monthOf = (at: Date, zone: string) => {
  const local = zonedNow(at, zone).toISOString().slice(0, 10);
  return { day: dayStart(local, zone), month: dayStart(`${local.slice(0, 7)}-01`, zone) };
};

export async function takeLead(
  prisma: PrismaClient,
  args: {
    brandId: string;
    affiliateId: string;
    offerId: string;
    apiKeyId?: string | null;
    lead: LeadIn;
    now?: Date;
  },
): Promise<TakeResult> {
  const now = args.now ?? new Date();
  const ref = args.lead.partnerRef?.trim() || null;
  if (ref) {
    const before = await prisma.lead.findUnique({
      where: { affiliateId_partnerRef: { affiliateId: args.affiliateId, partnerRef: ref } },
      select: { id: true, state: true, createdAt: true, offerId: true },
    });
    if (before) return { taken: true, again: true, lead: before };
  }
  const offer = await prisma.offer.findFirst({
    where: { id: args.offerId, brandId: args.brandId },
    include: {
      leadProduct: true,
      advertiser: { select: { status: true } },
      brand: { select: { timeZone: true, networkSettings: { select: { advertiserStatuses: true } } } },
      access: { where: { affiliateId: args.affiliateId }, select: { id: true } },
    },
  });
  if (!offer?.leadProduct) return { taken: false, status: 404, message: 'There is no such product' };
  const p = offer.leadProduct;
  // A private offer the partner is not let into does not exist for them
  if (offer.visibility === 'PRIVATE' && !offer.access.length)
    return { taken: false, status: 404, message: 'There is no such product' };

  const refuse = async (reason: LeadRefusal, field?: string, message?: string): Promise<TakeResult> => {
    const r = await prisma.lead.create({
      data: {
        id: randomUUID(),
        brandId: args.brandId,
        offerId: offer.id,
        affiliateId: args.affiliateId,
        apiKeyId: args.apiKeyId ?? null,
        state: 'REFUSED',
        refusal: reason,
        refusalNote: (message ?? LEAD_REFUSALS[reason]).slice(0, 300),
        country:
          typeof args.lead.fields.country === 'string'
            ? args.lead.fields.country.trim().toUpperCase().slice(0, 2)
            : null,
        language: args.lead.language?.slice(0, 8) ?? null,
        subIds: args.lead.subIds ?? {},
        createdAt: now,
      },
      select: { id: true },
    });
    return {
      taken: false,
      status: 422,
      leadId: r.id,
      reason,
      ...(field && { field }),
      message: message ?? LEAD_REFUSALS[reason],
    };
  };

  const statuses = readStatuses(offer.brand.networkSettings?.advertiserStatuses);
  const advertiserActive = statuses.find((s) => s.key === offer.advertiser.status)?.active ?? false;
  if (!p.enabled || offer.status !== 'ACTIVE' || !advertiserActive) return refuse('closed');
  if (needsAccess(offer) && !offer.access.length) return refuse('not_allowed');

  const settings = await leadSettings(prisma, args.brandId);
  const checked = checkLead(args.lead.fields, {
    fields: settings.fields,
    alsoRequired: p.alsoRequired,
    countries: p.countries.length ? p.countries : offer.countries,
    phoneRules: (p.phoneRules as unknown as PhoneRule[]) ?? [],
  });
  if (!checked.ok) return refuse(checked.reason, checked.field, checked.message);
  const consent = checkConsent(args.lead.consent, {
    versions: settings.consent.map((v) => v.version),
    maxAgeHours: settings.consentMaxAgeHours,
    now,
  });
  if (!consent.ok) return refuse('consent', 'consent');
  const language = (args.lead.language ?? checked.values.language ?? 'en').slice(0, 8).toLowerCase();
  const consentText = textIn(
    settings.consent.find((v) => v.version === consent.version)?.texts,
    language.slice(0, 2),
  );

  // LEAD-3: an offer routed by a distribution refuses a lead no rule could ever take
  const routed = p.distributionId;
  if (routed) {
    const note = await routeRefusal(prisma, routed, checked.country, language, now);
    if (note) return refuse('no_route', 'country', note);
  }
  const forwards = !!routed || p.forward;

  const emailHash = checked.email ? leadHash('email', checked.email) : null;
  const phoneHash = checked.phone ? leadHash('phone', checked.phone) : null;
  const dup: DuplicateRule = readDuplicateRule(p.duplicate);
  const { day, month } = monthOf(now, offer.brand.timeZone);
  const id = randomUUID();
  const schedule = readSchedule(p.schedule);

  const outcome = await prisma.$transaction(
    async (
      tx,
    ): Promise<{ refused: LeadRefusal } | { lead: { id: string; state: string; createdAt: Date } }> => {
      // One lead at a time per offer, so caps and duplicates hold under load
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lead:${offer.id}`}))`;
      if (dup.match !== 'off') {
        const since = new Date(now.getTime() - dup.days * 86_400_000);
        const by: Prisma.LeadWhereInput[] = [];
        const e = emailHash ? { emailHash } : null;
        const ph = phoneHash ? { phoneHash } : null;
        if (dup.match === 'email' && e) by.push(e);
        if (dup.match === 'phone' && ph) by.push(ph);
        if (dup.match === 'either') by.push(...[e, ph].filter((x) => x !== null));
        if (dup.match === 'both' && e && ph) by.push({ ...e, ...ph });
        if (by.length) {
          const seen = await tx.lead.findFirst({
            where: {
              ...(dup.across === 'offer' ? { offerId: offer.id } : { brandId: args.brandId }),
              state: { not: 'REFUSED' },
              createdAt: { gte: since },
              OR: by,
            },
            select: { id: true },
          });
          if (seen) return { refused: 'duplicate' as const };
        }
      }
      const count = (where: Prisma.LeadWhereInput) =>
        tx.lead.count({ where: { offerId: offer.id, state: { not: 'REFUSED' }, ...where } });
      if (p.dailyCap != null && (await count({ createdAt: { gte: day } })) >= p.dailyCap)
        return { refused: 'cap' as const };
      if (p.monthlyCap != null && (await count({ createdAt: { gte: month } })) >= p.monthlyCap)
        return { refused: 'cap' as const };
      if (
        p.partnerDailyCap != null &&
        (await count({ affiliateId: args.affiliateId, createdAt: { gte: day } })) >= p.partnerDailyCap
      )
        return { refused: 'partner_cap' as const };
      if (
        p.partnerMonthlyCap != null &&
        (await count({ affiliateId: args.affiliateId, createdAt: { gte: month } })) >= p.partnerMonthlyCap
      )
        return { refused: 'partner_cap' as const };
      const data: LeadData = { fields: checked.values, consentText };
      const lead = await tx.lead.create({
        data: {
          id,
          brandId: args.brandId,
          offerId: offer.id,
          affiliateId: args.affiliateId,
          apiKeyId: args.apiKeyId ?? null,
          partnerRef: ref,
          state: forwards ? 'QUEUED' : 'WAITING',
          distributionId: routed ?? null,
          country: checked.country,
          language,
          subIds: args.lead.subIds ?? {},
          data: encryptJson(data, leadDataContext(id)),
          emailHash,
          phoneHash,
          consentAt: consent.at,
          consentVersion: consent.version,
          // A routed lead is routed at once; each rule has its own hours
          nextAttemptAt: routed ? now : p.forward ? nextOpen(schedule, now) : null,
          eraseAfter: new Date(now.getTime() + settings.retentionDays * 86_400_000),
          createdAt: now,
        },
        select: { id: true, state: true, createdAt: true },
      });
      return { lead };
    },
  );
  if ('refused' in outcome) return refuse(outcome.refused);
  return { taken: true, again: false, lead: outcome.lead };
}

/** Takes a lead; the same partner ID sent twice at once gives back the first one */
export async function takeLeadOnce(
  prisma: PrismaClient,
  args: Parameters<typeof takeLead>[1],
): Promise<TakeResult> {
  try {
    return await takeLead(prisma, args);
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002' && args.lead.partnerRef) return takeLead(prisma, args);
    throw e;
  }
}

/** The fields of a lead, or null once erased */
export function leadFields(lead: { id: string; data: string | null }): LeadData | null {
  return lead.data ? decryptJson<LeadData>(lead.data, leadDataContext(lead.id)) : null;
}

// ─── Forwarding (LEAD-2, LEAD-4) ─────────────────────────────────────

export function readSchedule(raw: unknown): LeadSchedule {
  const s = raw as Partial<LeadSchedule> | null;
  return s && typeof s === 'object' && s.mode ? { ...DEFAULT_SCHEDULE, ...s } : DEFAULT_SCHEDULE;
}
export function readRetries(raw: unknown): LeadRetries {
  const r = raw as Partial<LeadRetries> | null;
  return r && typeof r === 'object' && Number.isInteger(r.attempts)
    ? { ...DEFAULT_RETRIES, ...r }
    : DEFAULT_RETRIES;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** An HS256 JWT */
export function signLeadJwt(secret: string, claims: Record<string, unknown>): string {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(claims));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

type ProductRow = NonNullable<Awaited<ReturnType<PrismaClient['leadProduct']['findUnique']>>>;

export interface BuiltRequest {
  method: 'GET' | 'POST' | 'PUT';
  url: string;
  body: string | null;
  headers: Record<string, string>;
}

/** The request for one try of one lead, from the offer's mapping */
export function buildLeadRequest(
  p: Pick<ProductRow, 'id' | 'method' | 'url' | 'format' | 'mapping' | 'headers' | 'auth' | 'authSecret'>,
  lead: { id: string; offerId: string; createdAt: Date; consentAt: Date | null; subIds: unknown },
  data: LeadData,
  extra: { partnerCode: string; attempt: number; now: Date },
): BuiltRequest {
  const sub = (lead.subIds ?? {}) as Record<string, string>;
  const values: Record<string, string> = {
    ...data.fields,
    lead_id: lead.id,
    phone_e164: data.fields.phone ? `+${data.fields.phone}` : '',
    partner_id: extra.partnerCode,
    offer_id: lead.offerId,
    consent_at: lead.consentAt?.toISOString() ?? '',
    consent_text: data.consentText,
    received_at: lead.createdAt.toISOString(),
    sub1: sub.sub1 ?? '',
    sub2: sub.sub2 ?? '',
    sub3: sub.sub3 ?? '',
    sub4: sub.sub4 ?? '',
    sub5: sub.sub5 ?? '',
  };
  const mapping = (Array.isArray(p.mapping) && p.mapping.length
    ? p.mapping
    : DEFAULT_MAPPING) as unknown as MappingRow[];
  const pairs = mappedValues(mapping, values);
  const method = (p.method === 'GET' || p.method === 'PUT' ? p.method : 'POST') as BuiltRequest['method'];
  const format = p.format === 'form' ? 'form' : 'json';
  let url = p.url ?? '';
  let body: string | null = null;
  const headers: Record<string, string> = {
    'user-agent': 'FundedBeyond-Leads/1.0',
    accept: 'application/json, */*',
    'idempotency-key': lead.id,
    'x-fb-lead': lead.id,
    'x-fb-attempt': String(extra.attempt),
  };
  if (method === 'GET') {
    const q = renderBody(pairs, 'form');
    url += (url.includes('?') ? '&' : '?') + q;
  } else {
    body = renderBody(pairs, format);
    headers['content-type'] = format === 'form' ? 'application/x-www-form-urlencoded' : 'application/json';
  }
  for (const h of (p.headers as unknown as HeaderRow[]) ?? []) headers[h.name.toLowerCase()] = h.value;
  const auth = (p.auth ?? { type: 'none' }) as unknown as LeadAuth;
  if (auth.type !== 'none' && p.authSecret) {
    const secret = decryptSecret(p.authSecret, leadSecretContext(p.id, 'auth'));
    const header = (auth.header || 'Authorization').toLowerCase();
    if (auth.type === 'api_key') headers[header] = `${auth.prefix ?? ''}${secret}`;
    else {
      const iat = Math.floor(extra.now.getTime() / 1000);
      const jwt = signLeadJwt(secret, {
        ...(auth.issuer && { iss: auth.issuer }),
        ...(auth.audience && { aud: auth.audience }),
        sub: lead.id,
        jti: `${lead.id}.${extra.attempt}`,
        iat,
        exp: iat + (auth.ttlSeconds ?? 300),
      });
      headers[header] = `${auth.prefix ?? 'Bearer '}${jwt}`;
    }
  }
  return { method, url, body, headers };
}

export interface LeadSendOptions {
  now?: Date;
  allowPrivateNetworks?: boolean;
  /** Tests: only these offers' leads */
  offerIds?: string[];
  limit?: number;
  /** Tests: replaces the real request */
  send?: (req: BuiltRequest, timeoutMs: number) => Promise<SendResult>;
}

/** A lease longer than the longest answer we wait for, so a slow answer is not taken for a stop */
const leaseMs = (timeoutSeconds: number) => timeoutSeconds * 1000 + 120_000;

/**
 * Sends that stopped half-way (the sender stopped, or its lease ran out): sent again only when the
 * advertiser ignores a lead ID it has had; otherwise UNCLEAR for staff.
 */
export async function recoverStuckLeads(prisma: PrismaClient, opts: LeadSendOptions = {}): Promise<number> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const stuck = await tx.$queryRaw<{ id: string; attempts: number; idempotent: boolean }[]>`
      SELECT l.id, l.attempts, p.idempotent FROM leads l
      JOIN lead_products p ON p.offer_id = COALESCE(l.target_offer_id, l.offer_id)
      WHERE l.state = 'SENDING' AND l.lease_until < ${now}
      ${opts.offerIds ? Prisma_in(opts.offerIds) : empty}
      FOR NO KEY UPDATE OF l SKIP LOCKED LIMIT 200`;
    for (const s of stuck) {
      const note = 'The sender stopped before the advertiser answered';
      await tx.leadAttempt.updateMany({
        where: { leadId: s.id, number: s.attempts, outcome: 'sending' },
        data: { outcome: 'unclear', error: note, finishedAt: now },
      });
      await tx.lead.update({
        where: { id: s.id },
        data: s.idempotent
          ? { state: 'QUEUED', nextAttemptAt: now, leaseUntil: null, lastError: note }
          : { state: 'UNCLEAR', nextAttemptAt: null, leaseUntil: null, lastError: note },
      });
    }
    return stuck.length;
  });
}

const empty = Prisma.empty;
const Prisma_in = (ids: string[]) => Prisma.sql`AND l.offer_id IN (${Prisma.join(ids)})`;

/** Claims due leads and sends each once */
export async function deliverDueLeads(
  prisma: PrismaClient,
  opts: LeadSendOptions = {},
): Promise<{
  sent: number;
  rejected: number;
  retrying: number;
  failed: number;
  unclear: number;
  recovered: number;
  movedOn: number;
  waiting: number;
  unplaced: number;
}> {
  const now = opts.now ?? new Date();
  const out = {
    sent: 0,
    rejected: 0,
    retrying: 0,
    failed: 0,
    unclear: 0,
    recovered: 0,
    movedOn: 0,
    waiting: 0,
    unplaced: 0,
  };
  out.recovered = await recoverStuckLeads(prisma, opts);
  const claimed = await prisma.$transaction(async (tx) => {
    type Due = {
      id: string;
      brand_id: string;
      attempts: number;
      route_tries: number;
      distribution_id: string | null;
      route_id: string | null;
      country: string | null;
      language: string | null;
      waiting_since: Date | null;
      timeout: number | null;
      schedule: unknown;
      route_schedule: unknown;
    };
    const due = await tx.$queryRaw<Due[]>`
      SELECT l.id, l.brand_id, l.attempts, l.route_tries, l.distribution_id, l.route_id, l.country,
        l.language, l.waiting_since, p.timeout_seconds AS timeout, p.schedule, r.schedule AS route_schedule
      FROM leads l
      LEFT JOIN lead_products p ON p.offer_id = COALESCE(l.target_offer_id, l.offer_id)
      LEFT JOIN lead_routes r ON r.id = l.route_id
      WHERE l.state = 'QUEUED' AND l.next_attempt_at <= ${now}
      ${opts.offerIds ? Prisma_in(opts.offerIds) : empty}
      ORDER BY l.next_attempt_at FOR NO KEY UPDATE OF l SKIP LOCKED LIMIT ${opts.limit ?? 50}`;
    const go: { id: string; number: number; timeout: number }[] = [];
    for (const d of due) {
      let timeout = d.timeout ?? 15;
      if (d.distribution_id && !d.route_id) {
        // LEAD-3: choose the advertiser now (the rule's hours and caps are part of the choice)
        const r = await routeLead(
          tx,
          {
            id: d.id,
            brandId: d.brand_id,
            distributionId: d.distribution_id,
            country: d.country,
            language: d.language,
            waitingSince: d.waiting_since,
          },
          now,
        );
        if (r.kind === 'wait') {
          await tx.lead.update({
            where: { id: d.id },
            data: { nextAttemptAt: r.until, waitingSince: d.waiting_since ?? now },
          });
          out.waiting++;
          continue;
        }
        if (r.kind === 'nobody') {
          await tx.lead.update({
            where: { id: d.id },
            data: { state: 'UNPLACED', nextAttemptAt: null, lastError: r.note },
          });
          out.unplaced++;
          continue;
        }
        const target = await tx.leadProduct.findUnique({
          where: { offerId: r.targetOfferId },
          select: { timeoutSeconds: true },
        });
        timeout = target?.timeoutSeconds ?? 15;
        await tx.lead.update({
          where: { id: d.id },
          data: {
            routeId: r.routeId,
            targetOfferId: r.targetOfferId,
            routedAt: now,
            routeTries: 0,
            waitingSince: null,
          },
        });
        d.route_tries = 0;
      } else {
        // The calling hours may have changed since it was queued (a rule's own, else the offer's)
        const hours = d.route_schedule ?? d.schedule;
        const open = nextOpen(readSchedule(hours), now);
        if (open.getTime() > now.getTime()) {
          await tx.lead.update({ where: { id: d.id }, data: { nextAttemptAt: open } });
          continue;
        }
      }
      const number = d.attempts + 1;
      const lead = await tx.lead.update({
        where: { id: d.id },
        data: {
          state: 'SENDING',
          attempts: number,
          routeTries: d.route_tries + 1,
          nextAttemptAt: null,
          leaseUntil: new Date(now.getTime() + leaseMs(timeout)),
        },
        select: { targetOfferId: true },
      });
      await tx.leadAttempt.create({
        data: {
          brandId: d.brand_id,
          leadId: d.id,
          number,
          outcome: 'sending',
          targetOfferId: lead.targetOfferId,
          startedAt: now,
        },
      });
      go.push({ id: d.id, number, timeout });
    }
    return go;
  });
  for (const c of claimed) {
    const r = await sendOne(prisma, c.id, c.number, c.timeout * 1000, opts);
    out[r]++;
  }
  return out;
}

type Outcome = 'sent' | 'rejected' | 'retrying' | 'failed' | 'unclear' | 'movedOn';

async function sendOne(
  prisma: PrismaClient,
  leadId: string,
  number: number,
  timeoutMs: number,
  opts: LeadSendOptions,
): Promise<Outcome> {
  const lead = await prisma.lead.findUniqueOrThrow({
    where: { id: leadId },
    include: { offer: { include: { leadProduct: true } }, affiliate: { select: { referralCode: true } } },
  });
  // A distribution sends it with the chosen rule's offer: its address, mapping, key and retries
  const target = lead.targetOfferId
    ? await prisma.leadProduct.findUnique({ where: { offerId: lead.targetOfferId } })
    : null;
  const p = (target ?? lead.offer.leadProduct) as ProductRow;
  const routed = !!(lead.distributionId && lead.routeId);
  const tries = routed ? lead.routeTries : number;
  const now = opts.now ?? new Date();
  const finish = async (
    o: Outcome,
    data: Prisma.LeadUpdateManyMutationInput,
    attempt: Prisma.LeadAttemptUpdateManyMutationInput,
  ) => {
    // LEAD-3: a routed lead the advertiser turned down, or that could not be sent there, goes on
    // to the next rule (its details must still be there)
    const moveOn = routed && (o === 'rejected' || o === 'failed') && lead.data !== null;
    const outcome: Outcome = moveOn ? 'movedOn' : o;
    const leadData: Prisma.LeadUpdateManyMutationInput = moveOn
      ? {
          state: 'QUEUED',
          nextAttemptAt: now,
          routeId: null,
          targetOfferId: null,
          routeTries: 0,
          lastError: data.lastError,
        }
      : data;
    return prisma.$transaction(async (tx) => {
      // Only if the lead is still ours: a send taken for stopped was settled already
      const mine = await tx.lead.updateMany({
        where: { id: leadId, state: 'SENDING', attempts: number },
        data: { leaseUntil: null, ...leadData },
      });
      if (moveOn && mine.count)
        await tx.leadRouting.create({
          data: {
            brandId: lead.brandId,
            leadId,
            outcome: o,
            routeId: lead.routeId,
            targetOfferId: lead.targetOfferId,
            reason: typeof data.lastError === 'string' ? data.lastError.slice(0, 500) : null,
            createdAt: now,
          },
        });
      let late = false;
      if (!mine.count) {
        late = true;
        // The answer came after the lease ran out. If the advertiser took it, the lead is settled:
        // an unclear one needs no check, and a queued one must not go again.
        if (o === 'sent')
          await tx.lead.updateMany({
            where: { id: leadId, state: { in: ['UNCLEAR', 'QUEUED'] } },
            data: {
              state: 'SENT',
              sentAt: data.sentAt,
              externalId: data.externalId,
              nextAttemptAt: null,
              lastError: null,
            },
          });
      }
      await tx.leadAttempt.updateMany({
        where: { leadId, number },
        data: {
          ...attempt,
          ...(late && {
            error: `The answer came after we stopped waiting${attempt.error ? `: ${attempt.error}` : ''}`,
          }),
          finishedAt: opts.now ?? new Date(),
        },
      });
      return mine.count ? outcome : o;
    });
  };
  const data = leadFields(lead);
  if (!data || !p.url)
    return finish(
      'failed',
      {
        state: 'FAILED',
        lastError: data ? 'The offer has no address to send leads to' : 'The lead’s details were erased',
      },
      { outcome: 'failed', error: data ? 'no address' : 'details erased' },
    );
  const req = buildLeadRequest(p, lead, data, {
    partnerCode: lead.affiliate.referralCode,
    attempt: number,
    now,
  });
  const r = opts.send
    ? await opts.send(req, timeoutMs)
    : await sendSafeRequest(req, {
        timeoutMs,
        ...(opts.allowPrivateNetworks !== undefined && { allowPrivateNetworks: opts.allowPrivateNetworks }),
      });
  const retries = readRetries(p.retries);
  const schedule = readSchedule(p.schedule);
  const answer = r.body ? r.body.slice(0, 500) : null;
  const base = { code: r.code, ms: r.ms, answer };
  const retry = async (error: string, unclear = false): Promise<Outcome> => {
    const wait = retryWait(retries, tries);
    if (wait == null)
      return unclear
        ? finish('unclear', { state: 'UNCLEAR', lastError: error }, { ...base, outcome: 'unclear', error })
        : finish('failed', { state: 'FAILED', lastError: error }, { ...base, outcome: 'failed', error });
    const at = nextOpen(schedule, new Date(now.getTime() + wait * 60_000));
    return finish(
      'retrying',
      { state: 'QUEUED', nextAttemptAt: at, lastError: error },
      { ...base, outcome: unclear ? 'unclear' : 'retry', error },
    );
  };

  if (r.code != null) {
    const a = readAnswer(r.code, r.body, (p.answer ?? {}) as AnswerRule);
    if (a.taken)
      return finish(
        'sent',
        { state: 'SENT', sentAt: opts.now ?? new Date(), externalId: a.externalId, lastError: null },
        { ...base, outcome: 'sent', error: null },
      );
    if (a.final)
      return finish(
        'rejected',
        { state: 'REJECTED', lastError: a.reason },
        { ...base, outcome: 'rejected', error: a.reason },
      );
    // A server error: it says it did not take the lead
    return retry(a.reason);
  }
  const error = r.error ?? 'no answer';
  if (!r.written) {
    // Never reached the advertiser: safe to send again (unless the address itself is refused)
    if (!r.retryable)
      return finish('failed', { state: 'FAILED', lastError: error }, { ...base, outcome: 'failed', error });
    return retry(error);
  }
  // The whole lead went, and no answer came back: it may have arrived
  if (p.idempotent) return retry(`${error}; sent again, the advertiser ignores a lead ID it has had`, true);
  return finish(
    'unclear',
    { state: 'UNCLEAR', lastError: `${error}: the advertiser may have it; check before sending it again` },
    { ...base, outcome: 'unclear', error },
  );
}

/** Staff: send a failed or unclear lead again now (audited by the caller) */
export async function sendLeadAgain(prisma: PrismaClient, leadId: string, now = new Date()) {
  const r = await prisma.lead.updateMany({
    where: {
      id: leadId,
      state: { in: ['FAILED', 'UNCLEAR', 'REJECTED', 'WAITING', 'UNPLACED'] },
      data: { not: null },
    },
    // A lead nobody took is routed again among the rules it was not turned down by
    data: { state: 'QUEUED', nextAttemptAt: now, lastError: null, waitingSince: null },
  });
  return r.count === 1;
}

/** Staff: an unclear lead did arrive (the advertiser confirmed it) */
export async function markLeadArrived(
  prisma: PrismaClient,
  leadId: string,
  externalId: string | null,
  now = new Date(),
) {
  const r = await prisma.lead.updateMany({
    where: { id: leadId, state: 'UNCLEAR' },
    data: { state: 'SENT', sentAt: now, externalId, lastError: null },
  });
  return r.count === 1;
}

// ─── Status updates ──────────────────────────────────────────────────

export type StatusUpdate =
  | { ok: true; leadId: string; status: string }
  | { ok: false; status: 404 | 422; message: string };

/** One update from the advertiser, by our lead ID or theirs */
export async function applyLeadStatus(
  prisma: PrismaClient,
  args: {
    offerId: string;
    leadId?: string | null;
    externalId?: string | null;
    theirs: string;
    note?: string | null;
    now?: Date;
  },
): Promise<StatusUpdate> {
  // The offer the advertiser signs for: the lead's own, or the one a distribution sent it with
  const lead = await prisma.lead.findFirst({
    where: {
      OR: [{ offerId: args.offerId, targetOfferId: null }, { targetOfferId: args.offerId }],
      state: { not: 'REFUSED' },
      ...(args.leadId ? { id: args.leadId } : { externalId: args.externalId ?? '__none__' }),
    },
  });
  if (!lead) return { ok: false, status: 404, message: 'There is no such lead' };
  const product = await prisma.leadProduct.findUnique({
    where: { offerId: args.offerId },
    select: { statusMap: true },
  });
  const { statuses } = await leadSettings(prisma, lead.brandId);
  const ours = mapStatus(args.theirs, (product?.statusMap ?? []) as unknown as StatusMapRow[], statuses);
  if (!ours)
    return {
      ok: false,
      status: 422,
      message: `The status ${args.theirs} is not known: add it to the offer’s status list`,
    };
  const now = args.now ?? new Date();
  await prisma.$transaction([
    prisma.leadStatusChange.create({
      data: {
        brandId: lead.brandId,
        leadId: lead.id,
        status: ours,
        theirs: args.theirs.slice(0, 60),
        note: args.note?.slice(0, 500) ?? null,
        source: 'advertiser',
        createdAt: now,
      },
    }),
    prisma.lead.update({ where: { id: lead.id }, data: { status: ours, statusAt: now } }),
  ]);
  return { ok: true, leadId: lead.id, status: ours };
}

export function statusSecretOf(p: { id: string; statusSecret: string | null }): string | null {
  return p.statusSecret ? decryptSecret(p.statusSecret, leadSecretContext(p.id, 'status')) : null;
}

// ─── Erasing (the brand's set time) ──────────────────────────────────

/** Erases the details of leads past their time; a lead not sent by then cannot be any more */
export async function eraseDueLeads(prisma: PrismaClient, now = new Date()): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.lead.findMany({
      where: { eraseAfter: { lte: now }, erasedAt: null },
      select: { id: true, state: true },
      take: 1000,
    });
    if (!due.length) return 0;
    const ids = due.map((d) => d.id);
    await tx.lead.updateMany({
      where: { id: { in: ids } },
      data: { data: null, emailHash: null, phoneHash: null, erasedAt: now },
    });
    await tx.lead.updateMany({
      where: { id: { in: ids }, state: { in: ['QUEUED', 'WAITING', 'UNCLEAR'] } },
      data: {
        state: 'FAILED',
        nextAttemptAt: null,
        lastError: 'The lead’s details were erased before it was sent',
      },
    });
    await tx.leadAttempt.updateMany({ where: { leadId: { in: ids } }, data: { answer: null } });
    return ids.length;
  });
}
