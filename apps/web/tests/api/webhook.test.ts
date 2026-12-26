/**
 * Click tracking (Phase 0 bug fixes), and the retired Refferq conversion paths.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestApiKey, createTestUser, prisma } from '../helpers/db';
import { TRACKER_URL, uniqueEmail } from '../helpers/env';
import { TestClient } from '../helpers/http';

let apiKey = '';
let affiliateId = '';
let referralCode = '';

beforeAll(async () => {
  const { user, affiliate } = await createTestUser({ role: 'AFFILIATE' });
  affiliateId = affiliate!.id;
  referralCode = affiliate!.referralCode;
  apiKey = (await createTestApiKey(user.id)).key;
});
afterAll(cleanup);

/** A browser click through the tracker; returns the click ID it lands with. */
async function trackerClick(): Promise<string> {
  const res = await fetch(`${TRACKER_URL}/r/${referralCode}`, {
    redirect: 'manual',
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0 Safari/537.36' },
  });
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location')!).searchParams.get('fbp_cid')!;
}

describe('click tracking', () => {
  it('forwards portal /r/ links to the tracker, which records the click', async () => {
    const res = await new TestClient().request(`/r/${referralCode}?c=promo&s1=x`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${TRACKER_URL}/r/${referralCode}?c=promo&s1=x`);

    const clickId = await trackerClick();
    expect(clickId).toBeTruthy();
    expect(await prisma.click.count({ where: { affiliateId } })).toBe(1);
  });
});

describe('Refferq conversion paths (retired in step 1.8)', () => {
  it.each(['/api/webhook/conversion', '/api/track/conversion', '/api/webhook/refund'])(
    '%s answers 410 and says where sales come from now',
    async (path) => {
      const res = await new TestClient().request(path, {
        headers: { 'x-api-key': apiKey },
        json: { event_type: 'purchase', customer_email: 'a@b.test', amount: 100 },
      });
      expect(res.status).toBe(410);
      expect(res.body.instead).toMatch(/trading platform/);
      expect(await prisma.platformEvent.count({ where: { affiliateId } })).toBe(0);
    },
  );
});
