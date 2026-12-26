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
