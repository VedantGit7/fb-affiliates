import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { identityProvider, levelFor, readApplicant, sumsub } from './index';
import type { IdentityContext } from './types';

const CREDENTIALS = { appToken: 'test-token', secretKey: 'test-secret', webhookSecret: 'test-webhook' };
const NOW = new Date('2026-12-12T10:00:00Z');

/** A context whose requests are recorded and answered from a list. */
function ctx(answers: { status?: number; body: unknown }[], over: Partial<IdentityContext> = {}) {
  const calls: { url: string; init: RequestInit & { headers: Record<string, string> } }[] = [];
  const context: IdentityContext = {
    environment: 'SIMULATOR',
    baseUrl: 'http://sim.test/sumsub',
    credentials: CREDENTIALS,
    settings: {},
    now: () => NOW,
    fetch: (async (url: string | URL, init: RequestInit) => {
      calls.push({ url: String(url), init: init as (typeof calls)[number]['init'] });
      const a = answers.shift() ?? { status: 500, body: {} };
      return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
    }) as typeof fetch,
    ...over,
  };
  return { context, calls };
}

describe('Sumsub requests', () => {
  it('signs the time, method, path and body with the secret key', async () => {
    const { context, calls } = ctx([{ body: { url: 'https://in.sumsub.test/websdk/abc' } }]);
    const r = await sumsub.start(context, {
      externalUserId: 'p1-individual',
      levelName: 'basic-kyc-level',
      email: 'maria@example.test',
      returnUrl: 'https://partners.example.test/back',
    });
    expect(r.url).toBe('https://in.sumsub.test/websdk/abc');
    const [call] = calls;
    const path = '/resources/sdkIntegrations/levels/-/websdkLink';
    expect(call?.url).toBe(`http://sim.test/sumsub${path}`);
    const ts = String(NOW.getTime() / 1000);
    expect(call?.init.headers).toMatchObject({
      'x-app-token': 'test-token',
      'x-app-access-ts': ts,
      'x-app-access-sig': createHmac('sha256', 'test-secret')
        .update(`${ts}POST${path}${call?.init.body}`)
        .digest('hex'),
    });
    expect(JSON.parse(String(call?.init.body))).toMatchObject({
      levelName: 'basic-kyc-level',
      userId: 'p1-individual',
    });
  });

  it('refuses an answer without a web link', async () => {
    for (const body of [{}, { url: 'javascript:alert(1)' }]) {
      await expect(
        sumsub.start(ctx([{ body }]).context, { externalUserId: 'p1', levelName: 'l' }),
      ).rejects.toThrow(/did not give a link/);
    }
  });

  it('reads an unknown applicant as started, and fails on refused keys', async () => {
    const ref = { externalUserId: 'p1', applicantId: null };
    expect(await sumsub.check(ctx([{ status: 404, body: {} }]).context, ref)).toMatchObject({
      status: 'STARTED',
      applicantId: null,
    });
    await expect(sumsub.check(ctx([{ status: 401, body: {} }]).context, ref)).rejects.toThrow();
  });
});

describe('where an applicant stands', () => {
  const review = (reviewStatus: string, reviewResult = {}) =>
    readApplicant({ id: 'a1', review: { reviewStatus, reviewResult } }).status;

  it('approves only a completed green review', () => {
    expect(review('init')).toBe('STARTED');
    expect(review('pending')).toBe('PENDING');
    expect(review('onHold')).toBe('PENDING');
    expect(review('pending', { reviewAnswer: 'GREEN' })).toBe('PENDING');
    expect(review('completed')).toBe('PENDING');
    expect(review('completed', { reviewAnswer: 'GREEN' })).toBe('APPROVED');
    expect(review('completed', { reviewAnswer: 'RED', reviewRejectType: 'RETRY' })).toBe('RETRY');
    expect(review('completed', { reviewAnswer: 'RED', reviewRejectType: 'FINAL' })).toBe('REJECTED');
    expect(readApplicant(null).status).toBe('STARTED');
  });

  it('reads the name in Latin letters when given, the company name and the country', () => {
    expect(
      readApplicant({
        id: 'a1',
        info: {
          firstName: 'Мария',
          firstNameEn: 'Maria',
          lastName: 'Борг',
          lastNameEn: 'Borg',
          country: 'MLT',
        },
        review: { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'GREEN' } },
      }),
    ).toMatchObject({ name: 'Maria Borg', country: 'MT' });
    expect(
      readApplicant({ info: { companyInfo: { companyName: 'Borg Ltd', country: 'CYP' } } }),
    ).toMatchObject({ name: 'Borg Ltd', country: 'CY' });
  });
});

describe('Sumsub webhooks', () => {
  const body = JSON.stringify({ type: 'applicantReviewed', applicantId: 'a1', externalUserId: 'p1-company' });
  const headers = (alg: string, key = 'test-webhook') =>
    new Headers({
      'x-payload-digest': createHmac(alg, key).update(body).digest('hex'),
      'x-payload-digest-alg': `HMAC_${alg.toUpperCase()}_HEX`,
    });

  it('accepts only the webhook secret over the body as sent', () => {
    const { context } = ctx([]);
    for (const alg of ['sha1', 'sha256', 'sha512'])
      expect(sumsub.verifyWebhook(context, body, headers(alg))).toBe(true);
    expect(sumsub.verifyWebhook(context, body, headers('sha256', 'other'))).toBe(false);
    expect(sumsub.verifyWebhook(context, `${body} `, headers('sha256'))).toBe(false);
    expect(sumsub.verifyWebhook(context, body, new Headers())).toBe(false);
    expect(sumsub.verifyWebhook(ctx([], { credentials: {} }).context, body, headers('sha256'))).toBe(false);
  });

  it('reads who it is about, and ignores what is not an event', () => {
    expect(sumsub.parseWebhook(body)).toMatchObject({ applicantId: 'a1', externalUserId: 'p1-company' });
    expect(sumsub.parseWebhook('not json')).toBeNull();
    expect(sumsub.parseWebhook('{}')).toBeNull();
  });
});

it('picks the level for the partner type', () => {
  const def = identityProvider('sumsub');
  expect(def).toBeTruthy();
  expect(levelFor(sumsub, {}, 'COMPANY')).toBe('basic-kyb-level');
  expect(levelFor(sumsub, { levelIndividual: ' my-level ' }, 'INDIVIDUAL')).toBe('my-level');
  expect(identityProvider('other')).toBeFalsy();
});
