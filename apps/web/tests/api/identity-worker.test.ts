/**
 * With the real worker running (WITH_WORKER=1; skipped otherwise): a partner's identity check whose
 * webhook was lost is settled by the worker, which also sends the email. Run it on the built
 * worker (dist/worker.mjs): it once could not find the mail package there, so sent nothing.
 */
import { randomBytes } from 'node:crypto';
import { refreshCompliance } from '@fb/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
const SIM = 'http://127.0.0.1:4010/identity';
const sim = (p: string, body: object) =>
  fetch(`${SIM}/_sim/${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
let account = '';
let profile = '';
describe.runIf(process.env.WITH_WORKER === '1')('identity checks with the real worker running', () => {
  beforeAll(async () => {
    await sim('reset', {});
  });
  afterAll(async () => {
    await cleanup();
    await prisma.identityCheck.deleteMany({ where: { providerId: account } });
    await prisma.identityProviderAccount.deleteMany({ where: { id: account } });
    await prisma.complianceProfile.deleteMany({ where: { id: profile } });
    await sim('reset', {});
  });
  it('settles a check whose webhook was lost and sends the email', async () => {
    const { client: risk } = await signInStaff('risk');
    account = (
      await risk.request('/api/admin/identity-providers', {
        json: {
          provider: 'sumsub',
          name: `Live ${run}`,
          environment: 'SIMULATOR',
          baseUrl: `${SIM}/sumsub`,
          credentials: {
            appToken: 'sim-sumsub-token',
            secretKey: 'sim-sumsub-secret',
            webhookSecret: 'sim-sumsub-webhook',
          },
        },
      })
    ).body.account.id;
    await risk.request(`/api/admin/identity-providers/${account}/test`, { method: 'POST' });
    expect(
      (
        await risk.request(`/api/admin/identity-providers/${account}`, {
          method: 'PUT',
          json: { status: 'ACTIVE' },
        })
      ).status,
    ).toBe(200);
    profile = (
      await risk.request('/api/admin/compliance/profiles', {
        json: {
          name: `Live ${run}`,
          countries: ['MT'],
          requirements: [{ type: 'IDENTITY_CHECK', label: 'Identity check' }],
        },
      })
    ).body.id;
    const user = await createTestUser({ role: 'AFFILIATE', compliance: 'none', prefix: 'live' });
    const id = user.affiliate?.id as string;
    await prisma.affiliate.update({ where: { id }, data: { country: 'MT' } });
    await refreshCompliance(prisma, id);
    const c = new TestClient();
    expect((await c.signIn(user.email, user.password)).status).toBe(200);
    await sim('config', { webhookUrl: 'http://127.0.0.1:9/lost' });
    const start = await c.request('/api/affiliate/compliance/identity', { method: 'POST' });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    await fetch(start.body.url, {
      method: 'POST',
      body: new URLSearchParams({ firstName: 'Live', lastName: 'Worker', country: 'MLT' }),
    });
    expect((await prisma.identityCheck.findFirstOrThrow({ where: { affiliateId: id } })).status).toBe(
      'STARTED',
    );
    await prisma.identityCheck.updateMany({ where: { affiliateId: id }, data: { nextCheckAt: new Date() } });
    await expect
      .poll(
        async () => (await prisma.identityCheck.findFirstOrThrow({ where: { affiliateId: id } })).status,
        { timeout: 90_000, interval: 2000 },
      )
      .toBe('APPROVED');
    await expect
      .poll(
        () =>
          prisma.emailMessage
            .findFirst({ where: { affiliateId: id, kind: 'identity_verified' } })
            .then((m) => m?.error ?? m?.status),
        { timeout: 60_000, interval: 2000 },
      )
      .toBe('SENT');
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id } })).verifiedName).toBe('Live Worker');
    expect((await c.request('/api/affiliate/compliance')).body.state).toBe('COMPLETE');
  }, 180_000);
});
