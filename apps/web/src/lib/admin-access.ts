/**
 * Which permission each back-office page needs. Used by the proxy (to block the page) and by
 * the admin sidebar (to hide links the user cannot open). The APIs behind each page check
 * their own permissions as well, so this is a convenience layer, not the security boundary.
 */
import type { StaffPermission } from '@fb/shared/permissions';

export const ADMIN_PAGE_PERMISSIONS: Readonly<Record<string, StaffPermission>> = {
  '/admin': 'dashboard.view',
  '/admin/partners': 'affiliates.view',
  '/admin/tasks': 'affiliates.view',
  '/admin/traders': 'referrals.view',
  '/admin/fraud': 'fraud.review',
  '/admin/compliance': 'compliance.review',
  '/admin/payouts': 'payouts.view',
  '/admin/invoices': 'invoices.view',
  '/admin/emails': 'emails.view',
  '/admin/email-services': 'emails.view',
  '/admin/broadcasts': 'broadcasts.view',
  '/admin/coupons': 'promo.view',
  '/admin/creatives': 'creatives.view',
  '/admin/links': 'creatives.view',
  '/admin/plans': 'plans.view',
  '/admin/ib-plans': 'plans.view',
  '/admin/kpis': 'plans.view',
  '/admin/promotions': 'plans.view',
  '/admin/loyalty': 'plans.view',
  '/admin/competitions': 'plans.view',
  '/admin/friends': 'friends.view',
  '/admin/content-kit': 'content.view',
  '/admin/apps': 'apps.view',
  '/admin/recalculations': 'commissions.adjust',
  '/admin/program-settings': 'settings.view',
  '/admin/team': 'staff.view',
  '/admin/audit': 'audit.view',
  '/admin/system': 'system.view',
  '/admin/troubleshoot': 'affiliates.view',
  '/admin/settings': 'settings.view',
  '/admin/countries': 'settings.view',
  '/admin/brands': 'brands.view',
  '/admin/network': 'network.view',
  '/admin/marketplace': 'marketplace.view',
  '/admin/reports': 'reports.view',
  '/admin/ai': 'ai.view',
  '/admin/trading': 'reports.view',
  '/admin/integrations': 'integrations.view',
  '/admin/data': 'events.view',
  '/admin/postbacks': 'integrations.view',
  '/admin/webhooks': 'integrations.view',
  // Everyone's own notification choices
  '/admin/notifications': 'account.self',
  '/admin/api-keys': 'integrations.view',
};

/** The permission a back-office page needs (longest matching prefix), or null if not an admin page. */
export function adminPagePermission(pathname: string): StaffPermission | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  let best: string | null = null;
  for (const prefix of Object.keys(ADMIN_PAGE_PERMISSIONS)) {
    if ((path === prefix || path.startsWith(`${prefix}/`)) && (!best || prefix.length > best.length)) {
      best = prefix;
    }
  }
  return best ? ADMIN_PAGE_PERMISSIONS[best] : null;
}
