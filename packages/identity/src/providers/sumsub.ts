/**
 * Sumsub (ONB-5), built from Sumsub's public API documentation and tried against the local
 * simulator only. The request and answer shapes below are OUR READING of those documents and must
 * be confirmed against a Sumsub sandbox before going live (OPEN-ITEMS).
 *
 * - Every request is signed: X-App-Token, X-App-Access-Ts (seconds) and X-App-Access-Sig, the
 *   hex HMAC-SHA256 of ts + method + path with query + body, keyed with the secret key.
 * - The partner opens a WebSDK link made for their externalUserId and level (Sumsub's own page:
 *   no provider script in our portal).
 * - The applicant is read back by externalUserId: review.reviewStatus (init, pending, queued,
 *   onHold, completed) and review.reviewResult (reviewAnswer GREEN or RED, reviewRejectType
 *   RETRY or FINAL, rejectLabels, clientComment for the partner, moderationComment for staff).
 * - Webhooks are signed with the webhook secret: X-Payload-Digest is the hex HMAC of the raw
 *   body, with the algorithm in X-Payload-Digest-Alg (HMAC_SHA1_HEX, HMAC_SHA256_HEX or
 *   HMAC_SHA512_HEX). A webhook only says which applicant changed; the result is read back.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { countryFromAlpha3 } from '@fb/shared/countries';
import { baseUrl, call, need } from '../http';
import type {
  CheckResult,
  IdentityContext,
  IdentityProviderDefinition,
  StartRequest,
  StartResult,
  WebhookEvent,
} from '../types';

const LABEL = 'Sumsub';
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

async function signed(
  ctx: IdentityContext,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  allow404 = false,
) {
  const { appToken, secretKey } = need(ctx, LABEL, 'appToken', 'secretKey');
  const text = body === undefined ? '' : JSON.stringify(body);
  const ts = String(Math.floor((ctx.now?.() ?? new Date()).getTime() / 1000));
  const sig = createHmac('sha256', secretKey)
    .update(ts + method + path + text)
    .digest('hex');
  return call(ctx, baseUrl(sumsub, ctx) + path, {
    method,
    headers: {
      accept: 'application/json',
      ...(text && { 'content-type': 'application/json' }),
      'x-app-token': appToken,
      'x-app-access-ts': ts,
      'x-app-access-sig': sig,
    },
    body: text || undefined,
    allow404,
  });
}

const applicantPath = (externalUserId: string) =>
  `/resources/applicants/-;externalUserId=${encodeURIComponent(externalUserId)}/one`;

/** Where a Sumsub applicant stands, from its review. */
export function readApplicant(body: unknown): CheckResult {
  const a = obj(body);
  const info = { ...obj(a.fixedInfo), ...obj(a.info) };
  const company = obj(info.companyInfo);
  const review = obj(a.review);
  const result = obj(review.reviewResult);
  const reviewStatus = str(review.reviewStatus) ?? 'init';
  const answer = str(result.reviewAnswer);
  const status: CheckResult['status'] =
    reviewStatus === 'completed' && answer === 'GREEN'
      ? 'APPROVED'
      : reviewStatus === 'completed' && answer === 'RED'
        ? str(result.reviewRejectType) === 'FINAL'
          ? 'REJECTED'
          : 'RETRY'
        : reviewStatus === 'init'
          ? 'STARTED'
          : 'PENDING';
  const person = [
    str(info.firstNameEn) ?? str(info.firstName),
    str(info.middleNameEn) ?? str(info.middleName),
    str(info.lastNameEn) ?? str(info.lastName),
  ]
    .filter(Boolean)
    .join(' ');
  const name = str(company.companyName) ?? (person || null);
  const created = str(review.createDate);
  return {
    applicantId: str(a.id),
    status,
    providerStatus: [reviewStatus, answer].filter(Boolean).join('/').slice(0, 60),
    rejectLabels: Array.isArray(result.rejectLabels)
      ? result.rejectLabels.filter((x): x is string => typeof x === 'string').slice(0, 20)
      : [],
    partnerMessage: str(result.clientComment)?.slice(0, 1000) ?? null,
    staffNote: str(result.moderationComment)?.slice(0, 1000) ?? null,
    name: name?.slice(0, 200) ?? null,
    country: countryFromAlpha3(company.country ?? info.country),
    submittedAt: status !== 'STARTED' && created ? new Date(created.replace(' ', 'T')) : null,
  };
}

const ALGS: Record<string, string> = {
  HMAC_SHA1_HEX: 'sha1',
  HMAC_SHA256_HEX: 'sha256',
  HMAC_SHA512_HEX: 'sha512',
};

export const sumsub: IdentityProviderDefinition = {
  key: 'sumsub',
  label: LABEL,
  description: 'Identity and company checks through Sumsub: the partner sends their ID on Sumsub’s page.',
  credentialFields: [
    { key: 'appToken', label: 'App token' },
    { key: 'secretKey', label: 'Secret key' },
    {
      key: 'webhookSecret',
      label: 'Webhook secret',
      help: 'The secret key of the webhook you add in Sumsub',
    },
  ],
  levelFields: [
    { key: 'levelIndividual', label: 'Level for individuals', default: 'basic-kyc-level' },
    { key: 'levelCompany', label: 'Level for companies', default: 'basic-kyb-level' },
  ],
  // Sumsub uses one address; sandbox and live are told apart by the app token
  baseUrls: { SANDBOX: 'https://api.sumsub.com', LIVE: 'https://api.sumsub.com' },

  async test(ctx) {
    // An unknown applicant: 404 with good keys, 401 with bad ones
    await signed(ctx, 'GET', applicantPath('fb-connection-test'), undefined, true);
    return 'Signed in to Sumsub';
  },

  async start(ctx, req: StartRequest): Promise<StartResult> {
    const r = await signed(ctx, 'POST', '/resources/sdkIntegrations/levels/-/websdkLink', {
      levelName: req.levelName,
      userId: req.externalUserId,
      ttlInSecs: req.ttlSeconds ?? 1800,
      ...(req.email && { applicantIdentifiers: { email: req.email } }),
      ...(req.returnUrl && { redirect: { successUrl: req.returnUrl, rejectUrl: req.returnUrl } }),
    });
    const url = str(obj(r.body).url);
    if (!url || !/^https?:\/\//.test(url)) throw new Error('Sumsub did not give a link');
    return { url, applicantId: null };
  },

  async check(ctx, ref): Promise<CheckResult> {
    const r = await signed(ctx, 'GET', applicantPath(ref.externalUserId), undefined, true);
    if (r.status === 404)
      return {
        applicantId: null,
        status: 'STARTED',
        providerStatus: 'not opened',
        rejectLabels: [],
        partnerMessage: null,
        staffNote: null,
        name: null,
        country: null,
        submittedAt: null,
      };
    return readApplicant(r.body);
  },

  verifyWebhook(ctx, rawBody, headers) {
    const secret = ctx.credentials.webhookSecret;
    const digest = headers.get('x-payload-digest');
    const alg = ALGS[headers.get('x-payload-digest-alg') ?? 'HMAC_SHA1_HEX'];
    if (!secret || !digest || !alg || !/^[a-f0-9]+$/i.test(digest)) return false;
    const want = createHmac(alg, secret).update(rawBody).digest();
    const got = Buffer.from(digest, 'hex');
    return got.length === want.length && timingSafeEqual(got, want);
  },

  parseWebhook(rawBody): WebhookEvent | null {
    let o: Obj;
    try {
      o = obj(JSON.parse(rawBody));
    } catch {
      return null;
    }
    const type = str(o.type);
    if (!type) return null;
    return {
      type: type.slice(0, 60),
      applicantId: str(o.applicantId),
      externalUserId: str(o.externalUserId),
      levelName: str(o.levelName),
    };
  },
};
