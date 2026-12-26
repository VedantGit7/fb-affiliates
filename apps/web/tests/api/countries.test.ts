/**
 * Countries everywhere: every field takes a real ISO code (the list the pickers show), a partner
 * sets their country once and staff change it after that, with the compliance profile re-checked
 * and the change in the audit log.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, signupFields } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
let admin: TestClient;

async function partner(country: string | null) {
  const p = await createTestUser({ role: 'AFFILIATE', prefix: `ctry-${run}` });
  const id = p.affiliate?.id as string;
  await prisma.affiliate.update({ where: { id }, data: { country } });
  const c = new TestClient();
  expect((await c.signIn(p.email, p.password)).status).toBe(200);
  return { ...p, id, c };
}

const putAccount = (c: TestClient, json: unknown) =>
  c.request('/api/affiliate/account', { method: 'PUT', json });

beforeAll(async () => {
  ({ client: admin } = await signInStaff('super_admin'));
});
afterAll(cleanup);

describe("a partner's own country", () => {
  it('can be set once when it is empty, and only to a real country', async () => {
    const p = await partner(null);
    const bad = await putAccount(p.c, { country: 'XX' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Choose a country from the list');

    const ok = await putAccount(p.c, { country: 'uk' }); // read as GB
    expect(ok.status).toBe(200);
    const a = await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } });
    expect(a.country).toBe('GB');
    // The compliance state was worked out again for the new country
    expect(a.complianceUpdatedAt).not.toBeNull();
  });

  it('cannot be changed or cleared by the partner once set', async () => {
    const p = await partner('DE');
    for (const country of ['FR', null, '']) {
      const r = await putAccount(p.c, { country });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('COUNTRY_LOCKED');
    }
    // Sending the same country with other details is fine
    expect((await putAccount(p.c, { country: 'DE', telegram: '@ctry_test' })).status).toBe(200);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } })).country).toBe('DE');
  });

  it('is changed by staff, re-checking compliance and recording the change', async () => {
    const p = await partner('DE');
    const before = await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } });
    expect(
      (await admin.request(`/api/admin/affiliates/${p.id}`, { method: 'PUT', json: { country: 'QQ' } }))
        .status,
    ).toBe(400);
    const r = await admin.request(`/api/admin/affiliates/${p.id}`, {
      method: 'PUT',
      json: { country: 'US' },
    });
    expect(r.status).toBe(200);
    const after = await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } });
    expect(after.country).toBe('US');
    expect(after.complianceUpdatedAt?.getTime()).toBeGreaterThan(before.complianceUpdatedAt?.getTime() ?? 0);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'PARTNER_UPDATED', objectId: p.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ country: { from: 'DE', to: 'US' } });
    // A US partner now needs a W-9
    const comp = await p.c.request('/api/affiliate/compliance');
    expect(comp.body.items.find((i: { type: string }) => i.type === 'TAX_FORM')?.taxForm).toBe('W9');
  });
});

describe('every country field takes only real countries', () => {
  it('sign-up', async () => {
    const r = await new TestClient().request('/api/auth/register', {
      json: {
        name: 'Country Test',
        email: uniqueEmail(`ctry-${run}`),
        password: `Pw-${run}-long-enough`,
        ...(await signupFields()),
        country: 'XX',
      },
    });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Choose a country from the list');
  });

  it('filters on partners, traders and reports', async () => {
    for (const path of ['/api/admin/affiliates', '/api/admin/traders']) {
      expect((await admin.request(`${path}?country=XX`)).status).toBe(400);
      expect((await admin.request(`${path}?country=gb`)).status).toBe(200);
    }
    const report = (c: string) =>
      admin.request(`/api/admin/reports?groupBy=country&measures=purchases&country=${c}`);
    expect((await report('XX')).status).toBe(400);
    expect((await report('GB')).status).toBe(200);
    expect((await report('~')).status).toBe(200); // "no country"
  });

  it('payout method countries and the plan simulator', async () => {
    const patch = (countries: string[]) =>
      admin.request('/api/admin/payment-settings', {
        method: 'PATCH',
        json: { methods: [{ methodKey: 'usdt_trc20', countries }] },
      });
    const before = (await admin.request('/api/admin/payment-settings')).body.methods.find(
      (m: { methodKey: string }) => m.methodKey === 'usdt_trc20',
    ).countries;
    expect((await patch(['GB', 'XX'])).status).toBe(400);
    expect((await patch(['gb', 'uk', 'DE'])).status).toBe(200);
    const got = (await admin.request('/api/admin/payment-settings')).body.methods.find(
      (m: { methodKey: string }) => m.methodKey === 'usdt_trc20',
    );
    expect(got.countries).toEqual(['GB', 'DE']); // once each
    expect((await patch(before)).status).toBe(200);

    const sim = await admin.request('/api/admin/plans/simulate', {
      json: { affiliate: 'x', type: 'PURCHASE', amountCents: 1, traderCountry: 'XX' },
    });
    expect(sim.status).toBe(400);
  });
});
