import { expect, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { TRACKER_URL } from '../helpers/env';

test.afterAll(cleanup);

test('a tracking link lands on the site with the click stored by the site script (TRK-1..4)', async ({
  page,
  context,
}) => {
  const { affiliate } = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-trk' });
  const code = affiliate!.referralCode;

  // The tracker redirects to the dev landing page (stands in for the Funded Beyond website)
  await page.goto(`${TRACKER_URL}/r/${code}?c=e2e&s1=browser&utm_source=test`);
  await expect(page).toHaveURL(/\/_dev\/landing\?/);
  const landed = new URL(page.url());
  const clickId = landed.searchParams.get('fbp_cid')!;
  expect(landed.searchParams.get('fbp_ref')).toBe(code);
  expect(landed.searchParams.get('utm_source')).toBe('test');

  // The site script read it back from its cookies
  const state = JSON.parse((await page.locator('#state').textContent()) ?? '{}');
  expect(state).toEqual({ clickId, referralCode: code, friend: null });

  // Registration links get the IDs; other parameters stay
  const href = new URL((await page.locator('#register').getAttribute('href'))!);
  expect(href.searchParams.get('fbp_cid')).toBe(clickId);
  expect(href.searchParams.get('fbp_ref')).toBe(code);
  expect(href.searchParams.get('lang')).toBe('en');

  // Hidden form fields are filled
  await expect(page.locator('input[name="fbp_cid"]')).toHaveValue(clickId);
  await expect(page.locator('input[name="fbp_ref"]')).toHaveValue(code);

  const cookies = Object.fromEntries((await context.cookies(TRACKER_URL)).map((c) => [c.name, c]));
  expect(cookies.fbp_cid?.value).toBe(clickId);
  expect(cookies.fbp_cid?.sameSite).toBe('Lax');

  const click = await prisma.click.findUniqueOrThrow({ where: { id: clickId }, include: { campaign: true } });
  expect(click).toMatchObject({ affiliateId: affiliate!.id, s1: 'browser', isBot: false, device: 'desktop' });
  expect(click.campaign?.key).toBe('e2e');
});
