/**
 * Permission catalogue and fixed roles (SPEC §3, §4.13: ROL-1, ROL-2, ROL-5).
 *
 * - A permission is one action on one area, such as `payouts.approve`.
 * - A role bundles permissions. It may include other roles and exclude permissions.
 * - Staff roles and affiliate roles are separate: a staff permission can never be granted
 *   to an affiliate role, and the reverse (checked by the tests).
 *
 * The roles are fixed in code in P1. The roles editor (P2) stores custom roles in the
 * database using the same shape, keyed by the same role keys.
 */

// ─── Permissions ─────────────────────────────────────────────────────

export const STAFF_PERMISSIONS = {
  'account.self': 'Use the back office and manage your own profile',
  'dashboard.view': 'See the admin dashboard',

  'affiliates.view': 'See affiliates and their details',
  'affiliates.manage': 'Edit affiliates, their groups and profiles; send them a new password link',
  'affiliates.delete':
    'Delete partners and cancel invitations, so the same person can be invited again (audited; a partner with history is closed and erased instead)',
  'affiliates.approve': 'Approve, reject, suspend or reactivate affiliates',
  'affiliates.login_as': 'Sign in as a partner to see their portal as they do, read-only (audited)',
  'affiliates.login_as_full': 'Sign in as a partner and make changes for them (audited)',
  'affiliates.sign_out': 'Sign a partner and their team out everywhere and revoke their API tokens',
  'affiliates.notes': 'Write notes and tasks on partners (staff only; partners never see them)',

  'referrals.view': 'See referred traders and leads',
  'referrals.manage': 'Add, edit, approve or reject referrals',

  'plans.view': 'See programs, commission plans and partner groups',
  'plans.manage': 'Create and change programs, commission plans and partner groups',
  'plans.approve': 'Approve or reject other people’s commission plan changes (when approval is on)',

  'commissions.view': 'See commissions',
  'commissions.approve': 'Approve commissions (move them out of the hold period)',
  'commissions.adjust': 'Adjust, hold or reverse commissions',

  'payouts.view': 'See payouts and balances',
  'payouts.approve': 'Create and approve payouts',
  'payouts.execute': 'Send payouts and mark them paid',
  'payouts.review_risk': 'Sign payments off at the Risk approval stage',
  'payouts.review_marketing': 'Sign payments off at the Marketing approval stage',

  'invoices.view': 'See self-billing invoices and download them',
  'invoices.manage': 'Edit the company details printed on invoices',

  'transactions.view': 'See purchases, transactions and refunds',
  'transactions.manage': 'Record transactions and refunds',

  'promo.view': 'See coupons and promo codes',
  'promo.manage': 'Create and change coupons and promo codes',

  'creatives.view': 'See creatives, landing pages and link settings',
  'creatives.manage': 'Upload and change creatives, landing pages and UTM templates',

  'friends.view': 'See refer a friend: traders, their friends, rewards and the report',
  'friends.manage': 'Change refer a friend: rewards, rules, texts, colours and the website widget',
  'friends.approve': 'Approve, pay or refuse refer-a-friend rewards',

  'emails.view': 'See system emails and the email log',
  'emails.manage': 'Send emails again and send test emails',

  'broadcasts.view': 'See news and offers sent to partners, and who got them',
  'broadcasts.send': 'Write news and offers and send them to a segment of partners',

  'reports.view': 'See reports and analytics; save report views',
  'reports.export': 'Export reports, email them and schedule them',

  'ai.view': 'See AI summaries, the questions asked and what each AI request cost',
  'ai.ask': 'Ask the AI a question about a report',
  'ai.manage':
    'Change AI reports: provider, model, monthly limit, instructions, who may ask, and the scheduled summaries',

  'content.view': 'See the content kit’s rules and everything partners made with it',
  'content.manage':
    'Change the content kit: on or off, approval, limits, tones, claims, risk wording, offers, kinds, sizes and banner templates',
  'content.approve': 'Approve, reject and withdraw what partners made with the content kit',
  'apps.view': 'See the third-party apps (chat, tag manager, CRM, tours, help chatbot) and their settings',
  'apps.manage': 'Switch third-party apps on and off and change who gets them, where, and what they receive',

  'integrations.view': 'See API keys, webhooks and integration settings',
  'integrations.manage': 'Create API keys and webhooks; change integration settings',

  'settings.view': 'See program settings',
  'settings.manage': 'Change program settings',

  'network.view':
    'See advertisers, offers, goals and what each result paid: the advertiser’s amount, the partner’s and the margin',
  'network.manage':
    'Create and change advertisers, offers, goals, payouts, markup, caps, landing pages, link patterns and the network lists',
  'network.applications': 'Let partners into offers or turn their requests down',
  'network.billing': 'Make advertiser invoices, record what advertisers paid and cancel invoices',
  'network.login_as': 'Sign in as an advertiser to see their portal as they do, read-only (audited)',

  'leads.view': 'See leads, each try to forward them and their statuses, without the visitors’ details',
  'leads.details': 'See the name, email, phone and other details of a lead (each look is audited)',
  'leads.manage':
    'Change the lead settings and each offer’s lead rules and forwarding; send a lead again and settle an unclear one',

  'marketplace.view': 'See the public partner marketplace: its settings and every listing, published or not',
  'marketplace.manage':
    'Change the public partner marketplace: publish it, its texts, pictures, categories, filters and listings',

  'brands.view': 'See the brands and their business units',
  'brands.manage':
    'Create brands and change them: name, addresses, currency, countries, sender, colour, logo, who may join, and the business units',

  'staff.view': 'See staff accounts and their roles',
  'staff.manage': 'Invite staff, change their roles, suspend them',

  'audit.view': 'See the audit log',
  'system.view':
    'See System health and be told when something stops or the nightly check of the money finds a difference',
  'privacy.manage': 'Export and erase personal data (GDPR requests)',
  'fraud.review': 'Review the fraud queue and decide on flagged activity',
  'compliance.review':
    'See partners’ documents and agreement records; approve or reject documents and upload them for partners',
  'compliance.manage':
    'Change compliance profiles, agreements, application questions, auto-approve rules and identity check providers',
  'fraud.manage': 'Change the fraud rules and thresholds, and partners’ risk and trust levels',
  'events.view': 'See raw platform events (purchases, sign-ups, refunds)',
  'data.manage':
    'Process failed events again, map platform fields and products, sync again from a date, import CSV files and undo imports',
} as const;

export const AFFILIATE_PERMISSIONS = {
  'portal.dashboard.view': 'See the partner dashboard',
  'portal.links.manage': 'Create and manage tracking links',
  'portal.reports.view': 'See partner reports',
  'portal.creatives.view': 'See and download creatives',
  'portal.commissions.view': 'See commissions',
  'portal.payouts.view': 'See payouts and balance',
  'portal.payouts.request': 'Request a payout',
  'portal.payout_methods.manage': 'Add and change payout methods',
  'portal.profile.manage': 'Change the partner profile and settings',
  'portal.postbacks.manage': 'Set up postbacks to the partner’s tracker and see their delivery log',
  'portal.users.manage': 'Invite and manage team members of this partner account',
  'portal.traders.view': 'See the traders the partner brought',
  'portal.promo.view': 'See promo codes',
  'portal.promo.request': 'Ask for promo codes, and make them for sub-affiliates',
  'portal.subs.manage': 'Invite sub-affiliates and see their results',
  'portal.compliance.manage': 'Accept agreements and send documents for the account',
  'portal.api.manage': 'Make and turn off API keys for the account',
  'portal.content.use': 'Make, edit, copy and download ads, posts and banners with the content kit',
  'portal.leads.send': 'Send leads to offers with an API key and see the leads sent',
} as const;

export type StaffPermission = keyof typeof STAFF_PERMISSIONS;
export type AffiliatePermission = keyof typeof AFFILIATE_PERMISSIONS;
export type Permission = StaffPermission | AffiliatePermission;

export const ALL_STAFF_PERMISSIONS = Object.keys(STAFF_PERMISSIONS) as StaffPermission[];
export const ALL_AFFILIATE_PERMISSIONS = Object.keys(AFFILIATE_PERMISSIONS) as AffiliatePermission[];

export function isStaffPermission(value: string): value is StaffPermission {
  return Object.hasOwn(STAFF_PERMISSIONS, value);
}

export function isAffiliatePermission(value: string): value is AffiliatePermission {
  return Object.hasOwn(AFFILIATE_PERMISSIONS, value);
}

/** Every permission that only lets you look (`*.view`), for read-only roles. */
const STAFF_VIEW_PERMISSIONS = ALL_STAFF_PERMISSIONS.filter((p) => p.endsWith('.view'));

// ─── Roles ───────────────────────────────────────────────────────────

export type RoleKind = 'staff' | 'affiliate';

export interface RoleDefinition<P extends Permission = Permission> {
  key: string;
  kind: RoleKind;
  label: string;
  description: string;
  /** Permissions granted directly. */
  permissions: readonly P[];
  /** Other roles (same kind) whose permissions this role also gets. */
  includes?: readonly string[];
  /** Permissions removed after includes are merged in. */
  excludes?: readonly P[];
  /** Account must have two-factor authentication before it can be used (ROL-5). */
  requires2fa: boolean;
}

export const STAFF_ROLES = {
  super_admin: {
    key: 'super_admin',
    kind: 'staff',
    label: 'Super admin',
    description: 'Everything, including staff accounts and settings.',
    permissions: ALL_STAFF_PERMISSIONS,
    requires2fa: true,
  },
  affiliate_manager: {
    key: 'affiliate_manager',
    kind: 'staff',
    label: 'Affiliate manager',
    description: 'Runs the partner program: affiliates, referrals, plans, creatives and promo codes.',
    permissions: [
      'account.self',
      'dashboard.view',
      'affiliates.view',
      'affiliates.manage',
      'affiliates.approve',
      'affiliates.login_as',
      'affiliates.notes',
      'referrals.view',
      'referrals.manage',
      'plans.view',
      'plans.manage',
      'commissions.view',
      'payouts.view',
      'transactions.view',
      'promo.view',
      'promo.manage',
      'friends.view',
      'friends.manage',
      'creatives.view',
      'creatives.manage',
      'emails.view',
      'broadcasts.view',
      'broadcasts.send',
      'reports.view',
      'reports.export',
      'ai.view',
      'ai.ask',
      'content.view',
      'content.approve',
      'apps.view',
      'network.view',
      'network.manage',
      'network.applications',
      'network.login_as',
      'leads.view',
      'leads.details',
      'leads.manage',
      'marketplace.view',
      'marketplace.manage',
    ],
    requires2fa: true,
  },
  risk: {
    key: 'risk',
    kind: 'staff',
    label: 'Risk and compliance',
    description:
      'Reviews fraud, holds or reverses commissions, suspends affiliates, signs payments off at the Risk stage. Sees the audit log.',
    permissions: [
      'account.self',
      'dashboard.view',
      'affiliates.view',
      'affiliates.approve',
      'affiliates.sign_out',
      'affiliates.notes',
      'referrals.view',
      'referrals.manage',
      'commissions.view',
      'commissions.adjust',
      'payouts.view',
      'transactions.view',
      'friends.view',
      'reports.view',
      'audit.view',
      'fraud.review',
      'fraud.manage',
      'compliance.review',
      'compliance.manage',
      'events.view',
      'payouts.review_risk',
      // Compliance of partners' marketing (step 4.7)
      'content.view',
      'content.approve',
    ],
    requires2fa: true,
  },
  marketing: {
    key: 'marketing',
    kind: 'staff',
    label: 'Marketing',
    description: 'Creatives, promo codes and partner emails; signs payments off at the Marketing stage.',
    permissions: [
      'account.self',
      'dashboard.view',
      'affiliates.view',
      'affiliates.notes',
      'plans.view',
      'promo.view',
      'promo.manage',
      'friends.view',
      'friends.manage',
      'creatives.view',
      'creatives.manage',
      'content.view',
      'content.manage',
      'content.approve',
      'apps.view',
      'apps.manage',
      'emails.view',
      'emails.manage',
      'broadcasts.view',
      'broadcasts.send',
      'reports.view',
      // Signs payments off at the Marketing stage (step 2.7), so it sees them
      'payouts.view',
      'payouts.review_marketing',
      // The public partner marketplace (step 4.14)
      'marketplace.view',
      'marketplace.manage',
    ],
    requires2fa: true,
  },
  finance: {
    key: 'finance',
    kind: 'staff',
    label: 'Finance',
    description: 'Approves commissions, runs payouts, invoices and refunds.',
    permissions: [
      'account.self',
      'dashboard.view',
      'affiliates.view',
      'affiliates.notes',
      // Read-only: refunds the platform missed are entered on the trader's page (EVT-9)
      'referrals.view',
      'plans.view',
      // Four-eyes on plan changes (COM-13): the affiliate managers change, finance approves
      'plans.approve',
      'commissions.view',
      'commissions.approve',
      'commissions.adjust',
      'payouts.view',
      'payouts.approve',
      'payouts.execute',
      'invoices.view',
      'invoices.manage',
      'transactions.view',
      'transactions.manage',
      'friends.view',
      'friends.approve',
      'reports.view',
      'reports.export',
      'ai.view',
      'ai.ask',
      'audit.view',
      // The nightly check of the money, and what stopped (step 4.1)
      'system.view',
      'network.view',
      'network.billing',
      'leads.view',
    ],
    requires2fa: true,
  },
  analyst: {
    key: 'analyst',
    kind: 'staff',
    label: 'Analyst (read-only)',
    description: 'Can see everything and export reports, but cannot change anything.',
    permissions: ['account.self', ...STAFF_VIEW_PERMISSIONS, 'reports.export', 'ai.ask'],
    excludes: ['staff.view', 'audit.view', 'system.view'],
    requires2fa: true,
  },
} as const satisfies Record<string, RoleDefinition<StaffPermission>>;

export const AFFILIATE_ROLES = {
  affiliate_sub_user: {
    key: 'affiliate_sub_user',
    kind: 'affiliate',
    label: 'Partner team member',
    description: 'Works on the partner account: links, creatives and reports. No money or account settings.',
    permissions: [
      'portal.dashboard.view',
      'portal.links.manage',
      'portal.reports.view',
      'portal.creatives.view',
      'portal.content.use',
      'portal.commissions.view',
    ],
    requires2fa: false,
  },
  affiliate_owner: {
    key: 'affiliate_owner',
    kind: 'affiliate',
    label: 'Partner account owner',
    description: 'Owns the partner account: everything, including payouts, payout methods and team members.',
    permissions: [
      'portal.payouts.view',
      'portal.payouts.request',
      'portal.payout_methods.manage',
      'portal.profile.manage',
      'portal.postbacks.manage',
      'portal.users.manage',
      'portal.traders.view',
      'portal.promo.view',
      'portal.promo.request',
      'portal.subs.manage',
      'portal.compliance.manage',
      'portal.api.manage',
      'portal.leads.send',
    ],
    includes: ['affiliate_sub_user'],
    requires2fa: false,
  },
} as const satisfies Record<string, RoleDefinition<AffiliatePermission>>;

export type StaffRoleKey = keyof typeof STAFF_ROLES;
export type AffiliateRoleKey = keyof typeof AFFILIATE_ROLES;
export type RoleKey = StaffRoleKey | AffiliateRoleKey;

const ROLES: Record<string, RoleDefinition> = { ...STAFF_ROLES, ...AFFILIATE_ROLES };

export const STAFF_ROLE_KEYS = Object.keys(STAFF_ROLES) as StaffRoleKey[];
export const DEFAULT_STAFF_ROLE: StaffRoleKey = 'super_admin';

export function isStaffRole(value: unknown): value is StaffRoleKey {
  return typeof value === 'string' && Object.hasOwn(STAFF_ROLES, value);
}

export function isAffiliateRole(value: unknown): value is AffiliateRoleKey {
  return typeof value === 'string' && Object.hasOwn(AFFILIATE_ROLES, value);
}

export function getRole(key: string): RoleDefinition | undefined {
  return Object.hasOwn(ROLES, key) ? ROLES[key] : undefined;
}

/**
 * All permissions a role grants: its own, plus included roles (recursively), minus excludes.
 * An unknown role grants nothing. Include cycles and cross-kind includes are errors.
 */
export function resolvePermissions(
  roleKey: string,
  roles: Record<string, RoleDefinition> = ROLES,
): Set<Permission> {
  const resolve = (key: string, path: string[]): Set<Permission> => {
    const role = Object.hasOwn(roles, key) ? roles[key] : undefined;
    if (!role) {
      if (path.length === 0) return new Set();
      throw new Error(`Role "${path.at(-1)}" includes unknown role "${key}"`);
    }
    if (path.includes(key)) throw new Error(`Role include cycle: ${[...path, key].join(' -> ')}`);

    const granted = new Set<Permission>(role.permissions);
    for (const included of role.includes ?? []) {
      const child = roles[included];
      if (child && child.kind !== role.kind) {
        throw new Error(`Role "${key}" (${role.kind}) cannot include "${included}" (${child.kind})`);
      }
      for (const p of resolve(included, [...path, key])) granted.add(p);
    }
    for (const p of role.excludes ?? []) granted.delete(p);
    return granted;
  };
  return resolve(roleKey, []);
}

const cache = new Map<string, ReadonlySet<Permission>>();

/** Cached `resolvePermissions` for the built-in roles. */
export function permissionsOf(roleKey: string | null | undefined): ReadonlySet<Permission> {
  if (!roleKey) return new Set();
  let set = cache.get(roleKey);
  if (!set) {
    set = resolvePermissions(roleKey);
    cache.set(roleKey, set);
  }
  return set;
}

export function hasPermission(roleKey: string | null | undefined, permission: Permission): boolean {
  return permissionsOf(roleKey).has(permission);
}

export function roleRequires2fa(roleKey: string | null | undefined): boolean {
  return roleKey ? (getRole(roleKey)?.requires2fa ?? false) : false;
}

// ─── Custom staff roles (ROL-1 editor) ───────────────────────────────

/** A role staff made in the roles editor. Keys never clash with the built-in roles. */
export interface CustomStaffRole {
  key: string;
  label: string;
  description?: string | null;
  permissions: readonly string[];
  includes: readonly string[];
  excludes: readonly string[];
}

export const CUSTOM_ROLE_KEY = /^[a-z][a-z0-9_]{1,39}$/;

function asDefinition(r: CustomStaffRole): RoleDefinition {
  return {
    key: r.key,
    kind: 'staff',
    label: r.label,
    description: r.description ?? '',
    permissions: r.permissions.filter(isStaffPermission),
    includes: r.includes,
    excludes: r.excludes.filter(isStaffPermission),
    requires2fa: true,
  };
}

/** Built-in staff roles plus the custom ones, as one map for `resolvePermissions`. */
export function staffRoleMap(custom: readonly CustomStaffRole[]): Record<string, RoleDefinition> {
  const map: Record<string, RoleDefinition> = { ...STAFF_ROLES };
  for (const r of custom) if (!Object.hasOwn(STAFF_ROLES, r.key)) map[r.key] = asDefinition(r);
  return map;
}

/** What a staff role key grants, built-in or custom. Unknown or broken roles grant nothing. */
export function resolveStaffPermissions(
  roleKey: string | null | undefined,
  custom: readonly CustomStaffRole[],
): Set<StaffPermission> {
  if (!roleKey) return new Set();
  if (Object.hasOwn(STAFF_ROLES, roleKey))
    return new Set(permissionsOf(roleKey) as ReadonlySet<StaffPermission>);
  try {
    return resolvePermissions(roleKey, staffRoleMap(custom)) as Set<StaffPermission>;
  } catch {
    return new Set();
  }
}

/**
 * Why a custom role cannot be saved, or null. `others` are the other custom roles (without this
 * one). Checks the key, the permissions, that included roles exist, and that there is no cycle.
 */
export function customRoleProblem(role: CustomStaffRole, others: readonly CustomStaffRole[]): string | null {
  if (!CUSTOM_ROLE_KEY.test(role.key))
    return 'The key is 2 to 40 lowercase letters, digits or _ and starts with a letter';
  if (Object.hasOwn(STAFF_ROLES, role.key)) return 'That key belongs to a built-in role';
  if (others.some((o) => o.key === role.key)) return 'A role with that key already exists';
  const bad = [...role.permissions, ...role.excludes].find((p) => !isStaffPermission(p));
  if (bad) return `Unknown permission: ${bad}`;
  const map = staffRoleMap([...others, role]);
  const missing = role.includes.find((k) => !map[k] || k === role.key);
  if (missing) return `Unknown role to include: ${missing}`;
  try {
    resolvePermissions(role.key, map);
  } catch (e) {
    return e instanceof Error && e.message.includes('cycle')
      ? 'Roles cannot include each other in a circle'
      : 'This role cannot be resolved';
  }
  if (resolvePermissions(role.key, map).size === 0) return 'The role grants no permissions';
  return null;
}

// ─── Partner team members (PRT-13) ───────────────────────────────────

/** What an account owner may give a team member. Money and account changes stay with the owner. */
export const MEMBER_GRANTABLE: readonly AffiliatePermission[] = [
  'portal.dashboard.view',
  'portal.links.manage',
  'portal.creatives.view',
  'portal.reports.view',
  'portal.traders.view',
  'portal.commissions.view',
  'portal.payouts.view',
  'portal.promo.view',
  'portal.promo.request',
  'portal.postbacks.manage',
  'portal.subs.manage',
  'portal.leads.send',
];

/** A member limited to some campaigns works only with links, creatives and reports for them. */
export const CAMPAIGN_LIMITED: readonly AffiliatePermission[] = [
  'portal.links.manage',
  'portal.creatives.view',
  'portal.reports.view',
];

/** The default for a new team member. */
export const MEMBER_DEFAULT: readonly AffiliatePermission[] = permissionsOfDefaultMember();

function permissionsOfDefaultMember(): AffiliatePermission[] {
  return [...permissionsOf('affiliate_sub_user')].filter((p): p is AffiliatePermission =>
    MEMBER_GRANTABLE.includes(p as AffiliatePermission),
  );
}

/** What a team member may do: what the owner granted, within what members may have. */
export function memberPermissions(
  granted: readonly string[],
  allCampaigns: boolean,
): Set<AffiliatePermission> {
  const allowed = allCampaigns ? MEMBER_GRANTABLE : CAMPAIGN_LIMITED;
  return new Set(allowed.filter((p) => granted.includes(p)));
}

/** Everything the owner of a partner account may do. */
export function ownerPermissions(): Set<AffiliatePermission> {
  return new Set(permissionsOf('affiliate_owner') as ReadonlySet<AffiliatePermission>);
}
