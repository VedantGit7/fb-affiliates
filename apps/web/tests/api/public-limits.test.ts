/**
 * Step 5.2: the limit on each public address that had no test of its own, and that a refusal
 * reveals nothing. Each client comes from its own made-up address, so the limits of other tests
 * are not touched. docs/SECURITY.md lists every public address with its limit and its test.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser } from '../helpers/db';
import { TestClient } from '../helpers/http';

afterAll(cleanup);

/** Calls `send` until it is refused or `max + 1` calls were made; returns the statuses. */
async function until429(max: number, send: () => Promise<{ status: number }>): Promise<number[]> {
  const seen: number[] = [];
  for (let i = 0; i <= max; i++) {
    const s = (await send()).status;
    seen.push(s);
    if (s === 429) break;
  }
  return seen;
}

describe('sign-in and password reset (Better Auth limits)', () => {
  it('password reset: the same answer for any address, then 3 a minute', async () => {
    const { email } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient();
    const ask = (e: string) =>
      c.request('/api/auth/request-password-reset', { json: { email: e, redirectTo: '/reset-password' } });
    const known = await ask(email);
    const unknown = await ask(`nobody-${Date.now()}@example.com`);
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    // Nobody can learn from the answer whether an account exists
    expect(unknown.body).toEqual(known.body);
    expect((await ask(email)).status).toBe(200);
    expect((await ask(email)).status).toBe(429);
  });

  it('sign-in codes by email: 3 sent a minute', async () => {
    const c = new TestClient();
    const statuses = await until429(3, () =>
      c.request('/api/auth/email-otp/send-verification-otp', {
        json: { email: `nobody-${Date.now()}@example.com`, type: 'sign-in' },
      }),
    );
    expect(statuses.at(-1)).toBe(429);
    expect(statuses.length).toBe(4);
  });

  it('second-factor codes: 5 tries a minute, a stranger gets nothing', async () => {
    for (const path of ['/api/auth/two-factor/verify-totp', '/api/auth/two-factor/verify-backup-code']) {
      const c = new TestClient();
      const statuses = await until429(5, () => c.request(path, { json: { code: '000000' } }));
      expect(
        statuses.slice(0, 5).every((s) => s === 401 || s === 400),
        path,
      ).toBe(true);
      expect(statuses[5], path).toBe(429);
    }
  });
});

describe('public addresses of the app', () => {
  it('the join and application checks: 60 in ten minutes', async () => {
    for (const path of ['/api/auth/join', '/api/auth/application']) {
      const c = new TestClient();
      const statuses = await until429(60, () => c.request(path));
      expect(
        statuses.slice(0, 60).every((s) => s === 200),
        path,
      ).toBe(true);
      expect(statuses[60], path).toBe(429);
    }
  });

  it('the join check names only the inviter’s first name, and nothing for a made-up code', async () => {
    const r = await new TestClient().request('/api/auth/join?sub=NO-SUCH-CODE');
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['error', 'inviteOnly']);
  });

  it('unsubscribe: a made-up link is refused, 60 in ten minutes', async () => {
    const c = new TestClient();
    const statuses = await until429(60, () =>
      c.request('/api/unsubscribe?t=not-a-real-token', { json: { on: false } }),
    );
    expect(statuses.slice(0, 60).every((s) => s === 404)).toBe(true);
    expect(statuses[60]).toBe(429);
  });

  it('Telegram webhook: refused without the secret header, 60 refusals in ten minutes', async () => {
    const c = new TestClient();
    const statuses = await until429(60, () =>
      c.request('/api/webhook/telegram', {
        json: { update_id: 1 },
        headers: { 'x-telegram-bot-api-secret-token': 'guess' },
      }),
    );
    expect(statuses.slice(0, 60).every((s) => s === 401)).toBe(true);
    expect(statuses[60]).toBe(429);
  });

  it('identity check webhook: an unsigned call is refused and reveals nothing', async () => {
    const c = new TestClient();
    const unsigned = await c.request('/api/webhook/identity/sumsub', { json: { type: 'applicantReviewed' } });
    expect([401, 503]).toContain(unsigned.status);
    expect(Object.keys(unsigned.body)).toEqual(['error']);
    expect((await c.request('/api/webhook/identity/nope', { json: {} })).status).toBe(404);
  });

  it('health says only whether the database answers', async () => {
    const r = await new TestClient().request('/api/health');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, db: 'up' });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});
