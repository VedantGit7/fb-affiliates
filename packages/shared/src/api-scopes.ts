/**
 * Scopes of API keys (SPEC API-1). A key acts as the person who made it: each scope stands for some
 * of the permissions that person can hold, and a call may use a permission only when the key's
 * scopes include it AND the person still has it. So a key never does more than its owner, and
 * loses what they lose. No scope covers money: payments are approved and sent in the back office.
 */
import type { AffiliatePermission, StaffPermission } from './permissions';

export type ApiAudience = 'STAFF' | 'PARTNER';

interface ScopeDefinition<P> {
  label: string;
  description: string;
  /** What calls with this scope may use */
  permissions: readonly P[];
  /** The scope changes data */
  write?: boolean;
}

export const STAFF_SCOPES = {
  'reports:read': {
    label: 'Reports',
    description: 'Totals per day, partner, campaign, country and so on, for the partners you see',
    permissions: ['reports.view'],
  },
  'partners:read': {
    label: 'Partners',
    description: 'Partners with their contact details, group, manager, status and results',
    permissions: ['affiliates.view'],
  },
  'partners:write': {
    label: 'Change partner status',
    description: 'Approve, reject, suspend or reactivate partners (they get the usual email)',
    permissions: ['affiliates.view', 'affiliates.approve'],
    write: true,
  },
  'traders:read': {
    label: 'Traders',
    description: 'Traders by platform ID, with their partner, purchases and commission (no names or emails)',
    permissions: ['referrals.view'],
  },
  'sales:read': {
    label: 'Sales',
    description: 'The list of sales and refunds in reports (add Reports as well)',
    permissions: ['transactions.view'],
  },
  'commissions:read': {
    label: 'Commissions',
    description: 'Commissions with their status, rate, trader and event',
    permissions: ['commissions.view'],
  },
  'payments:read': {
    label: 'Payments',
    description: 'Payments and their status; payments cannot be approved or sent with a key',
    permissions: ['payouts.view'],
  },
  'events:read': {
    label: 'Platform events',
    description: 'Sign-ups, purchases, refunds and the other events received, with their status',
    permissions: ['events.view'],
  },
  'promo_codes:read': {
    label: 'Promo codes',
    description: 'Promo codes, their discount and the partner they belong to',
    permissions: ['promo.view'],
  },
  'promo_codes:write': {
    label: 'Make promo codes',
    description: 'Make promo codes for the program or for a partner',
    permissions: ['promo.view', 'promo.manage'],
    write: true,
  },
} as const satisfies Record<string, ScopeDefinition<StaffPermission>>;

export const PARTNER_SCOPES = {
  'reports:read': {
    label: 'Reports',
    description: 'Your results per day, campaign, sub-ID, country and product',
    permissions: ['portal.reports.view'],
  },
  'traders:read': {
    label: 'Traders',
    description: 'The traders you brought, by platform ID, with their purchases and your commission',
    permissions: ['portal.traders.view'],
  },
  'commissions:read': {
    label: 'Commissions',
    description: 'The list of your commissions and what each was earned on',
    permissions: ['portal.commissions.view'],
  },
  'payments:read': {
    label: 'Balance and payments',
    description: 'Your balance, statement and payments; a payout cannot be requested with a key',
    permissions: ['portal.payouts.view'],
  },
  'links:read': {
    label: 'Links and campaigns',
    description: 'Your tracking links, short links and campaigns with their results',
    permissions: ['portal.links.manage'],
  },
  'links:write': {
    label: 'Make links and campaigns',
    description: 'Make short links and campaigns',
    permissions: ['portal.links.manage'],
    write: true,
  },
  'promo_codes:read': {
    label: 'Promo codes',
    description: 'Your promo codes and what they brought',
    permissions: ['portal.promo.view'],
  },
  'creatives:read': {
    label: 'Creatives',
    description: 'Banners and other material with your link in it',
    permissions: ['portal.creatives.view'],
  },
  'leads:read': {
    label: 'Leads',
    description:
      'The offers you may send leads to, their fields and consent wording, and the leads you sent with their status',
    permissions: ['portal.leads.send'],
  },
  'leads:write': {
    label: 'Send leads',
    description: 'Send leads to the offers you may promote',
    permissions: ['portal.leads.send'],
    write: true,
  },
} as const satisfies Record<string, ScopeDefinition<AffiliatePermission>>;

export type StaffScope = keyof typeof STAFF_SCOPES;
export type PartnerScope = keyof typeof PARTNER_SCOPES;

const catalogue = (audience: ApiAudience): Record<string, ScopeDefinition<string>> =>
  audience === 'STAFF' ? STAFF_SCOPES : PARTNER_SCOPES;

export interface ScopeView {
  key: string;
  label: string;
  description: string;
  write: boolean;
}

/** The scopes a person may give a key: those whose every permission they hold themselves. */
export function grantableScopes(audience: ApiAudience, held: ReadonlySet<string>): ScopeView[] {
  return Object.entries(catalogue(audience))
    .filter(([, s]) => s.permissions.every((p) => held.has(p)))
    .map(([key, s]) => ({ key, label: s.label, description: s.description, write: !!s.write }));
}

/** What a key may use right now: its scopes' permissions, within what its owner holds. */
export function scopePermissions(
  audience: ApiAudience,
  scopes: readonly string[],
  held: ReadonlySet<string>,
): Set<string> {
  const all = catalogue(audience);
  return new Set(
    scopes
      .flatMap((s) => (Object.hasOwn(all, s) ? (all[s]?.permissions ?? []) : []))
      .filter((p) => held.has(p)),
  );
}

/** `fbk_` and 32 random bytes in base64url: easy for secret scanners to find. */
export const API_KEY_PATTERN = /^fbk_[A-Za-z0-9_-]{43}$/;
/** Shown to recognise a key: `fbk_` and six characters. */
export const API_KEY_PREFIX_LENGTH = 10;

export const API_KEY_LIMITS = {
  /** Keys in use per person */
  perUser: 20,
  allowedIps: 20,
  staffPerMinute: 600,
  partnerPerMinute: 120,
} as const;
