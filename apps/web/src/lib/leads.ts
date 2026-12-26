/**
 * Leads on the screens and the API (LEAD-1, LEAD-2, LEAD-4): the brand's lead settings, each
 * offer's lead rules and forwarding, and what staff and partners see of a lead.
 *
 * Secrets (the advertiser's API key or JWT secret, and the status secret) are write-only: they are
 * stored encrypted and the screens only learn whether one is set. The forwarding address is checked
 * as postback addresses are: a public server, on an allowed port.
 */
import {
  buildLeadRequest,
  encryptLeadSecret,
  leadFields,
  leadSettings,
  readRetries,
  readSchedule,
} from '@fb/ingest';
import { parseCountryList } from '@fb/shared/countries';
import {
  answerRuleProblem,
  authProblem,
  CONSENT_MAX_AGE_HOURS,
  consentTextsProblem,
  DEFAULT_MAPPING,
  DEFAULT_RETRIES,
  DEFAULT_SCHEDULE,
  DUPLICATE_MATCH,
  duplicateRuleProblem,
  headersProblem,
  type LeadAuth,
  type LeadField,
  type LeadStatus,
  leadFieldsProblem,
  leadStatusesProblem,
  mappingProblem,
  maskEmail,
  maskPhone,
  phoneRulesProblem,
  RETENTION_DAYS,
  readDuplicateRule,
  retriesProblem,
  scheduleProblem,
  statusLabel,
  statusMapProblem,
} from '@fb/shared/leads';
import { textIn } from '@fb/shared/offers';
import { checkPostbackTemplate, postbacksAllowPrivateNetworks } from '@fb/shared/postbacks';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { API_PUBLIC_URL } from '@/lib/integrations';
import { prisma } from '@/lib/prisma';

export { leadSettings };

// ─── The brand's settings ────────────────────────────────────────────

export const leadSettingsInput = z
  .object({
    fields: z.unknown(),
    statuses: z.unknown(),
    retentionDays: z
      .number()
      .int()
      .min(RETENTION_DAYS.min, `Keep leads ${RETENTION_DAYS.min} day or more`)
      .max(RETENTION_DAYS.max, `Keep leads at most ${RETENTION_DAYS.max} days`),
    consentMaxAgeHours: z
      .number()
      .int()
      .min(CONSENT_MAX_AGE_HOURS.min, 'Consent is at least an hour old')
      .max(CONSENT_MAX_AGE_HOURS.max, `Consent is at most ${CONSENT_MAX_AGE_HOURS.max} hours old`),
    // A new wording makes a new version; the old ones are kept as they were
    consent: z.unknown(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const a = leadFieldsProblem(v.fields);
    if (a) ctx.addIssue({ code: 'custom', message: a, path: ['fields'] });
    const b = leadStatusesProblem(v.statuses);
    if (b) ctx.addIssue({ code: 'custom', message: b, path: ['statuses'] });
    const c = consentTextsProblem(v.consent);
    if (c) ctx.addIssue({ code: 'custom', message: c, path: ['consent'] });
  });

export async function leadSettingsView(brandId = brandNow()) {
  const s = await leadSettings(prisma, brandId);
  const current = s.consent[0] ?? null;
  return {
    fields: s.fields,
    statuses: s.statuses,
    retentionDays: s.retentionDays,
    consentMaxAgeHours: s.consentMaxAgeHours,
    consent: current ? { version: current.version, texts: current.texts as Record<string, string> } : null,
    consentVersions: s.consent.length,
  };
}

// ─── An offer's lead rules and forwarding ────────────────────────────

const cap = z.number().int().min(0, 'A cap is 0 or more').max(10_000_000).nullable();

export const leadProductInput = z
  .object({
    enabled: z.boolean(),
    countries: z.array(z.string()).max(250),
    phoneRules: z.unknown(),
    alsoRequired: z.array(z.string().max(40)).max(30),
    duplicate: z.unknown(),
    dailyCap: cap,
    monthlyCap: cap,
    partnerDailyCap: cap,
    partnerMonthlyCap: cap,
    forward: z.boolean(),
    method: z.enum(['POST', 'PUT', 'GET']),
    url: z.string().trim().max(2000).nullable(),
    format: z.enum(['json', 'form']),
    mapping: z.unknown(),
    headers: z.unknown(),
    auth: z.unknown(),
    // undefined: keep the one stored; null: remove it; a string: the new one
    authSecret: z.string().trim().min(1, 'Enter the key').max(2000).nullable().optional(),
    answer: z.unknown(),
    schedule: z.unknown(),
    retries: z.unknown(),
    idempotent: z.boolean(),
    timeoutSeconds: z.number().int().min(2, 'Wait at least 2 seconds').max(60, 'Wait at most 60 seconds'),
    statusMap: z.unknown(),
    // LEAD-3: route the leads by a distribution instead of this offer's own forwarding
    distributionId: z.string().max(40).nullable().optional(),
  })
  .strict();
export type LeadProductInput = z.infer<typeof leadProductInput>;

/** The problem with an offer's lead setup, or null */
export function leadProductProblem(
  v: LeadProductInput,
  fields: readonly LeadField[],
  statuses: readonly LeadStatus[],
  hasSecret: boolean,
): { path: string; message: string } | null {
  const countries = parseCountryList(v.countries);
  if (countries.bad.length) return { path: 'countries', message: `Not a country: ${countries.bad[0]}` };
  const checks: [string, string | null][] = [
    ['phoneRules', phoneRulesProblem(v.phoneRules)],
    ['duplicate', duplicateRuleProblem(v.duplicate)],
    ['mapping', mappingProblem(v.mapping, fields)],
    ['auth', authProblem(v.auth)],
    ['headers', headersProblem(v.headers, (v.auth as LeadAuth | undefined)?.header ?? 'Authorization')],
    ['answer', answerRuleProblem(v.answer)],
    ['schedule', scheduleProblem(v.schedule)],
    ['retries', retriesProblem(v.retries)],
    ['statusMap', statusMapProblem(v.statusMap, statuses)],
  ];
  for (const [path, message] of checks) if (message) return { path, message };
  const known = new Set(fields.map((f) => f.key));
  const unknown = v.alsoRequired.find((k) => !known.has(k));
  if (unknown) return { path: 'alsoRequired', message: `There is no field ${unknown}` };
  if (v.forward || v.url) {
    if (!v.url) return { path: 'url', message: 'Enter the address leads are sent to' };
    if (/[{}]/.test(v.url)) return { path: 'url', message: 'The address cannot contain { or }' };
    const c = checkPostbackTemplate(v.url, { allowPrivateNetworks: postbacksAllowPrivateNetworks() });
    if (!c.ok) return { path: 'url', message: c.error };
  }
  const auth = v.auth as LeadAuth;
  const willHaveSecret = v.authSecret === undefined ? hasSecret : v.authSecret !== null;
  if (v.forward && auth.type !== 'none' && !willHaveSecret)
    return { path: 'authSecret', message: 'Enter the advertiser’s key or secret' };
  return null;
}

export const DEFAULT_LEAD_PRODUCT = {
  enabled: false,
  countries: [] as string[],
  phoneRules: [],
  alsoRequired: [] as string[],
  duplicate: readDuplicateRule(null),
  dailyCap: null,
  monthlyCap: null,
  partnerDailyCap: null,
  partnerMonthlyCap: null,
  forward: false,
  method: 'POST' as const,
  url: null,
  format: 'json' as const,
  mapping: DEFAULT_MAPPING,
  headers: [],
  auth: { type: 'none' },
  answer: { idPath: 'data.id', reasonPath: 'reason', okPath: 'status', okValues: ['accepted'] },
  schedule: DEFAULT_SCHEDULE,
  retries: DEFAULT_RETRIES,
  idempotent: false,
  timeoutSeconds: 15,
  statusMap: [],
  distributionId: null as string | null,
};

export const statusUrl = (offerId: string) => `${API_PUBLIC_URL}/leads/${offerId}/status`;

type ProductRow = NonNullable<Awaited<ReturnType<typeof prisma.leadProduct.findUnique>>>;

/** An offer's lead setup as the screens see it: the secrets only as "set" */
export function leadProductView(offerId: string, p: ProductRow | null) {
  if (!p)
    return {
      ...DEFAULT_LEAD_PRODUCT,
      exists: false,
      hasAuthSecret: false,
      hasStatusSecret: false,
      statusUrl: statusUrl(offerId),
    };
  const { authSecret, statusSecret, id: _id, brandId: _b, offerId: _o, updatedAt, ...rest } = p;
  return {
    ...rest,
    duplicate: readDuplicateRule(p.duplicate),
    mapping: Array.isArray(p.mapping) && p.mapping.length ? p.mapping : DEFAULT_MAPPING,
    auth: p.auth && typeof p.auth === 'object' && 'type' in p.auth ? p.auth : { type: 'none' },
    schedule: readSchedule(p.schedule),
    retries: readRetries(p.retries),
    exists: true,
    updatedAt,
    hasAuthSecret: !!authSecret,
    hasStatusSecret: !!statusSecret,
    statusUrl: statusUrl(offerId),
  };
}

/** What would be sent for a sample lead, with the key hidden (nothing is sent) */
export function previewRequest(p: ProductRow, fields: readonly LeadField[]) {
  const sample: Record<string, string> = {};
  for (const f of fields)
    sample[f.key] =
      f.type === 'email'
        ? 'ana.garcia@example.com'
        : f.type === 'phone'
          ? '34612345678'
          : f.type === 'country'
            ? 'ES'
            : f.type === 'select'
              ? (f.options?.[0] ?? '')
              : f.key === 'first_name'
                ? 'Ana'
                : f.key === 'last_name'
                  ? 'García'
                  : f.type === 'number'
                    ? '1'
                    : f.type === 'date'
                      ? '1990-01-01'
                      : 'es';
  const now = new Date();
  const req = buildLeadRequest(
    { ...p, authSecret: null },
    { id: 'sample-lead-id', offerId: p.offerId, createdAt: now, consentAt: now, subIds: { sub1: 'sub-one' } },
    { fields: sample, consentText: 'The visitor’s consent wording' },
    { partnerCode: 'PARTNERCODE', attempt: 1, now },
  );
  const auth = p.auth as unknown as LeadAuth;
  if (auth?.type && auth.type !== 'none') {
    req.headers[(auth.header || 'Authorization').toLowerCase()] =
      `${auth.prefix ?? (auth.type === 'jwt' ? 'Bearer ' : '')}${auth.type === 'jwt' ? '<a JWT signed with the secret>' : '<the key>'}`;
  }
  return req;
}

export function encryptedSecret(productId: string, kind: 'auth' | 'status', secret: string) {
  return encryptLeadSecret(productId, kind, secret);
}

// ─── A lead, as staff and partners see it ────────────────────────────

type LeadRow = NonNullable<Awaited<ReturnType<typeof prisma.lead.findUnique>>>;

export function leadRowView(
  l: LeadRow & {
    offer?: { name: string } | null;
    affiliate?: { referralCode: string } | null;
    targetOffer?: { name: string } | null;
  },
  statuses: readonly LeadStatus[],
) {
  return {
    id: l.id,
    createdAt: l.createdAt,
    offerId: l.offerId,
    offer: l.offer?.name ?? null,
    partner: l.affiliate?.referralCode ?? null,
    partnerRef: l.partnerRef,
    state: l.state,
    refusal: l.refusal,
    refusalNote: l.refusalNote,
    country: l.country,
    attempts: l.attempts,
    nextAttemptAt: l.nextAttemptAt,
    sentAt: l.sentAt,
    externalId: l.externalId,
    lastError: l.lastError,
    status: l.status,
    statusLabel: l.status ? statusLabel(statuses, l.status) : null,
    statusAt: l.statusAt,
    distributionId: l.distributionId,
    targetOfferId: l.targetOfferId,
    target: l.targetOffer?.name ?? null,
    erased: !!l.erasedAt,
    eraseAfter: l.eraseAfter,
  };
}

/** The visitor's details, for staff who may see them */
export function leadDetails(l: LeadRow) {
  return leadFields(l);
}

/** A partner's own lead: its email and phone masked, statuses in their language */
export function partnerLeadView(
  l: LeadRow & { offer?: { name: string; portalTexts: unknown } | null },
  statuses: readonly LeadStatus[],
  language: string,
) {
  const d = l.data ? leadFields(l) : null;
  const title = l.offer
    ? textIn((l.offer.portalTexts as { title?: unknown } | null)?.title, language) || l.offer.name
    : null;
  return {
    id: l.id,
    partner_lead_id: l.partnerRef,
    created_at: l.createdAt,
    offer_id: l.offerId,
    offer: title,
    state: l.state,
    refusal: l.refusal,
    // A lead no advertiser took carries the brand's text for it
    refusal_note: l.state === 'UNPLACED' ? l.lastError : l.refusalNote,
    country: l.country,
    email: maskEmail(d?.fields.email),
    phone: maskPhone(d?.fields.phone),
    status: l.status,
    status_label: l.status ? statusLabel(statuses, l.status, language) : null,
    status_at: l.statusAt,
  };
}

export const DUPLICATE_MATCHES = DUPLICATE_MATCH;
