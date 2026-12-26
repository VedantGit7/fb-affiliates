import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { TRACKER_URL } from '../helpers/env';

// Needs the tracker started with TRACKER_SETTINGS_CACHE_SECONDS=0 (as CI does), so it sees the
// connector created here at once.
const connectors: string[] = [];
test.afterAll(async () => {
  await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
  await cleanup();
});

test('the site script decorates registration links with the platform connector parameters', async ({
  page,
}) => {
  const conn = await prisma.connector.create({
    data: {
      platform: 'match_trader',
      name: `e2e ${randomBytes(3).toString('hex')}`,
      environment: 'SIMULATOR',
      settings: {
        registration: {
          hosts: ['join.example.test'],
          params: { cid: '{click_id}', aff: '{ref}', utm_source: 'partners' },
        },
      },
    },
  });
  connectors.push(conn.id);
  const { affiliate } = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-plat' });
  const code = affiliate?.referralCode ?? '';

  await page.goto(`${TRACKER_URL}/r/${code}`);
  await expect(page).toHaveURL(/\/_dev\/landing\?/);
  const clickId = new URL(page.url()).searchParams.get('fbp_cid') ?? '';

  const href = new URL((await page.locator('#join').getAttribute('href')) ?? '');
  expect(href.searchParams.get('cid')).toBe(clickId);
  expect(href.searchParams.get('aff')).toBe(code);
  expect(href.searchParams.get('utm_source')).toBe('partners');
  expect(href.searchParams.has('fbp_cid')).toBe(false);
});
