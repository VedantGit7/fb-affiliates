import { describe, expect, it } from 'vitest';
import { matchesPage } from '@/components/admin/command-menu';
import { ADMIN_PAGE_PERMISSIONS } from '@/lib/admin-access';
import { ALWAYS_IN_MENU, HIDEABLE_PAGES, NAV_ITEMS } from '@/lib/admin-nav';

describe('the staff menu list', () => {
  it('gives every page a permission and lists each page once', () => {
    for (const i of NAV_ITEMS) expect(ADMIN_PAGE_PERMISSIONS[i.url], i.url).toBeDefined();
    expect(new Set(NAV_ITEMS.map((i) => i.url)).size).toBe(NAV_ITEMS.length);
  });

  it('never lets the pages that must stay be hidden', () => {
    for (const u of ALWAYS_IN_MENU) {
      expect(NAV_ITEMS.some((i) => i.url === u)).toBe(true);
      expect(HIDEABLE_PAGES).not.toContain(u);
    }
    expect(HIDEABLE_PAGES.length).toBe(NAV_ITEMS.length - ALWAYS_IN_MENU.length);
  });

  it('finds pages by title, group and other words, every word typed', () => {
    const page = (url: string) => {
      const found = NAV_ITEMS.find((i) => i.url === url);
      if (!found) throw new Error(`${url} is not in the menu`);
      return found;
    };
    expect(matchesPage(page('/admin/plans'), 'Marketing', 'commission')).toBe(true);
    expect(matchesPage(page('/admin/plans'), 'Marketing', 'cpa rates')).toBe(true);
    expect(matchesPage(page('/admin/integrations'), 'Configure', 'match-trader')).toBe(true);
    expect(matchesPage(page('/admin/loyalty'), 'Marketing', 'GOLD')).toBe(true);
    expect(matchesPage(page('/admin/plans'), 'Marketing', 'commission payouts')).toBe(false);
    expect(matchesPage(page('/admin/plans'), 'Marketing', '')).toBe(true);
  });
});
