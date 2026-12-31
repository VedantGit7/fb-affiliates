/**
 * Data scope (ROL-3) and partner team permissions (PRT-13), checked on the source: every staff
 * route either limits what it reads to the caller's partners, needs every partner, or works on
 * programme settings only; every partner route names the permission it needs.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAffiliatePermission } from '@fb/shared/permissions';
import { describe, expect, it } from 'vitest';
import { affiliateFilter, inScope, scopedTo } from './access';

const appDir = fileURLToPath(new URL('../app', import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name === 'route.ts' ? [join(dir, e.name)] : [],
  );
}
const rel = (f: string) => relative(appDir, f).replaceAll('\\', '/');

/** Routes on programme settings, staff, or the caller's own records: no partner data. */
const PROGRAMME_SETTINGS = new Set(
  [
    'ai/settings',
    'apps',
    'apps/me',
    'apps/me/help',
    'apps/me/tours/[key]',
    'content-kit/settings',
    'analytics-tag',
    'brands/[id]',
    'brands/switch',
    'broadcasts/preview',
    'commission-settings',
    'compliance/agreements',
    'compliance/agreements/[id]',
    'compliance/agreements/[id]/publish',
    'compliance/application',
    'compliance/profiles',
    'compliance/profiles/[id]',
    'creatives',
    'creatives/[id]',
    'emails/preview',
    'emails/templates/[kind]',
    'emails/test',
    'exchange-rates',
    'ib-plans',
    'ib-plans/[id]',
    'ib-plans/[id]/versions',
    'instrument-groups',
    'instrument-groups/[id]',
    'fraud/quality-rules',
    'fraud/quality-rules/[id]',
    'fraud/learned',
    'fraud/learned/mode',
    'fraud/learned/model',
    'fraud/learned/train',
    'fraud/rules',
    'identity-providers',
    'identity-providers/[id]',
    'identity-providers/[id]/test',
    'invoices/settings',
    // The public partner marketplace (step 4.14): its texts, listings and pictures, no partner data
    'marketplace',
    'marketplace/listings',
    'marketplace/listings/[id]',
    'marketplace/listings/[id]/picture',
    'marketplace/listings/order',
    'marketplace/picture',
    'staff-access',
    'portal-languages',
    'program-rules',
    'lists',
    'kpis',
    'kpis/[id]',
    'kpis/preview',
    'competitions',
    'competitions/[id]',
    'competitions/[id]/actions',
    'competitions/[id]/picture',
    'friends',
    'friends/actions',
    'friends/decision',
    'friends/preview',
    'loyalty',
    'loyalty/[id]',
    'loyalty/[id]/actions',
    'loyalty/[id]/decision',
    'links/domains/[id]',
    'links/landing-pages',
    'links/landing-pages/[id]',
    'links/settings',
    'links/smart',
    'links/smart/[id]',
    'links/utm-templates',
    'links/utm-templates/[id]',
    'email-services',
    'email-services/[id]',
    'email-services/[id]/test',
    'email-services/order',
    'master-splits',
    // The staff menu choices, and the owner's first steps (counts only, no partner's data)
    'menu',
    'setup-guide',
    // The person's own daily summary choice (6.69)
    'digest',
    // The add forms' lists: managers, groups, the tag names in use, languages and two settings
    'affiliates/add-options',
    'partner-groups',
    'partner-settings',
    'payment-settings',
    'payout-providers',
    'payout-providers/[id]',
    'payout-providers/[id]/test',
    'plan-changes',
    'plan-changes/[id]',
    'plans',
    'plans/[id]',
    'profile',
    'regions',
    'regions/[id]',
    'programs',
    'promotions',
    'promotions/[id]',
    'report-columns',
    'resources',
    'saved-reports',
    'saved-views',
    'settings',
    'settings/integration',
    'settings/profile',
    'team',
    'team/roles',
    'team/roles/[key]',
    'telegram-bot',
    // How long the sign-in record is kept and when staff are told (6.71)
    'troubleshoot/settings',
  ].map((r) => `api/admin/${r}/route.ts`),
);

const SCOPE_HELPERS =
  /\b(visibleAffiliateIds|denyOutOfScope|requireFullScope|targetOutOfScope|affiliateFilter|mineOnly|segmentOptions|countAudience)\(/;

describe('every staff route respects the data scope (ROL-3)', () => {
  const routes = walk(join(appDir, 'api', 'admin'));
  for (const file of routes) {
    const name = rel(file);
    it(name, () => {
      const src = readFileSync(file, 'utf8');
      if (PROGRAMME_SETTINGS.has(name)) {
        expect(SCOPE_HELPERS.test(src), `${name} is listed as settings but uses a scope helper`).toBe(false);
        return;
      }
      expect(SCOPE_HELPERS.test(src), `${name} reads partner data without the data scope`).toBe(true);
    });
  }
  it('lists only routes that exist', () => {
    const names = new Set(routes.map(rel));
    for (const r of PROGRAMME_SETTINGS) expect(names.has(r), r).toBe(true);
  });
});

describe('every partner route names the permission it needs (PRT-13)', () => {
  const routes = walk(join(appDir, 'api', 'affiliate'));
  it('finds the partner routes', () => expect(routes.length).toBeGreaterThan(20));
  for (const file of routes) {
    it(rel(file), () => {
      const src = readFileSync(file, 'utf8');
      // Retired Refferq routes answer 410, and the programme's colours are not partner data
      if (src.includes('legacyGone(') || rel(file) === 'api/affiliate/branding/route.ts') {
        expect(src).not.toMatch(/prisma\.(affiliate|commission|payment|trader|click)\b/);
        return;
      }
      const calls = [...src.matchAll(/requireAffiliate\(request(?:, \{([^}]*)\})?\)/g)];
      expect(calls.length, 'calls requireAffiliate').toBeGreaterThan(0);
      for (const c of calls) {
        const opts = c[1] ?? '';
        const perm = opts.match(/permission: '([a-z_.]+)'/)?.[1];
        // Only the agreements a partner must accept may be read without a permission
        if (!perm) {
          expect(opts, `${rel(file)} calls requireAffiliate without a permission`).toMatch(
            /allowAgreementsDue: true/,
          );
          continue;
        }
        expect(isAffiliatePermission(perm), `${perm} is not a partner permission`).toBe(true);
      }
    });
  }
});

describe('scope helpers', () => {
  it('null means every partner', () => {
    expect(inScope(null, 'a')).toBe(true);
    expect(inScope(null, null)).toBe(true);
    expect(scopedTo(null)).toEqual({});
    expect(affiliateFilter(null, 'a')).toEqual({ affiliateId: 'a' });
    expect(affiliateFilter(null)).toEqual({});
  });
  it('a list limits to those partners', () => {
    expect(inScope(['a'], 'a')).toBe(true);
    expect(inScope(['a'], 'b')).toBe(false);
    expect(inScope(['a'], null)).toBe(false);
    expect(scopedTo(['a'])).toEqual({ affiliateId: { in: ['a'] } });
    expect(scopedTo(['a'], 'masterId')).toEqual({ masterId: { in: ['a'] } });
    expect(affiliateFilter(['a'], 'a')).toEqual({ affiliateId: 'a' });
    expect(affiliateFilter(['a'], 'b')).toEqual({ affiliateId: { in: [] } });
    expect(affiliateFilter(['a'])).toEqual({ affiliateId: { in: ['a'] } });
  });
});
