import { expect, type Page } from '@playwright/test';

/**
 * Picks a country in a country picker (components/country-select.tsx): opens the field with this
 * label, types `search` and clicks the country whose name starts with `name`.
 */
export async function pickCountry(page: Page, label: string, search: string, name: string) {
  await page.getByLabel(label, { exact: true }).click();
  const box = page.getByPlaceholder('Search countries');
  await box.fill(search);
  await page
    .getByRole('option', { name: new RegExp(`^${name}`) })
    .first()
    .click();
  await expect(box).toBeHidden();
}

/**
 * Picks a partner in a partner picker (components/admin/partner-picker.tsx): opens the field with
 * this label, types `search` (a name, email or code) and clicks the partner whose row shows `code`.
 */
export async function pickPartner(page: Page, label: string, search: string, code: string) {
  await page.getByLabel(label, { exact: true }).click();
  const box = page.getByPlaceholder('Search by name, email or code');
  await box.fill(search);
  await page.getByRole('option').filter({ hasText: code }).first().click();
  await expect(box).toBeHidden();
}
