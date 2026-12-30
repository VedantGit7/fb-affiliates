/**
 * The owner's first steps (4.105, 6.68): what a new programme needs before partners can earn and be
 * paid. Each step ticks itself off from the data where the data shows it; the owner can also mark
 * any step done (a one-person firm has no team to invite, a firm may keep the example plan). The
 * list sits on the dashboard until every step is done or the owner hides it.
 */
import { missingCompanyDetails, readInvoiceCompany } from '@fb/engine';
import { prisma } from '@/lib/prisma';

export const SETUP_STEPS = [
  {
    key: 'platform',
    title: 'Connect the trading platform',
    text: 'Sign-ups and challenge purchases reach the system from Match-Trader or the Events API.',
    href: '/admin/integrations',
    needs: 'integrations.view',
  },
  {
    key: 'plan',
    title: 'Check the commission plan',
    text: 'Partners earn under the brand default until they get a plan of their own.',
    href: '/admin/plans',
    needs: 'plans.view',
  },
  {
    key: 'payout',
    title: 'Choose how partners are paid',
    text: 'Switch on the payout methods partners can choose, with their minimums and fees.',
    href: '/admin/payouts?tab=settings',
    needs: 'payouts.view',
  },
  {
    key: 'invoice',
    title: 'Fill in the invoice company details',
    text: 'The company name and address printed on every self-billing invoice.',
    href: '/admin/invoices',
    needs: 'invoices.view',
  },
  {
    key: 'email',
    title: 'Add an email service',
    text: 'Invitations, password links and payment notices go out through it.',
    href: '/admin/email-services',
    needs: 'emails.view',
  },
  {
    key: 'partner',
    title: 'Add your first partner',
    text: 'Invite a partner by email, or let them apply through the sign-up page.',
    href: '/admin/partners',
    needs: 'affiliates.view',
  },
  {
    key: 'team',
    title: 'Invite your team',
    text: 'Give each staff member their own sign-in and a role with only what they need.',
    href: '/admin/team',
    needs: 'staff.view',
  },
] as const;

export type SetupStepKey = (typeof SETUP_STEPS)[number]['key'];
export const SETUP_STEP_KEYS = SETUP_STEPS.map((s) => s.key) as SetupStepKey[];

export interface GuideState {
  hidden: boolean;
  done: SetupStepKey[];
}

/** The stored { hidden, done } with anything unknown dropped */
export function readGuideState(raw: unknown): GuideState {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const done = Array.isArray(o.done)
    ? o.done.filter((k): k is SetupStepKey => SETUP_STEP_KEYS.includes(k))
    : [];
  return { hidden: o.hidden === true, done: [...new Set(done)] };
}

/** Which steps the data already shows as done */
export async function detectSetup(brandId: string): Promise<Record<SetupStepKey, boolean>> {
  const [brand, connectors, plans, assignments, payoutMethods, mailProviders, partners, staff] =
    await Promise.all([
      prisma.brand.findUniqueOrThrow({
        where: { id: brandId },
        select: { name: true, invoiceSettings: true },
      }),
      prisma.connector.count({ where: { brandId, status: 'ACTIVE' } }),
      prisma.commissionPlan.count({ where: { brandId } }),
      prisma.planAssignment.count({ where: { plan: { brandId } } }),
      prisma.payoutMethodSetting.count({ where: { brandId, enabled: true } }),
      prisma.mailProvider.count({ where: { brandId, enabled: true } }),
      prisma.affiliate.count({ where: { brandId } }),
      // Staff who may work in this brand: those limited to it, and those not limited to any (6.69)
      prisma.user.count({
        where: {
          role: 'ADMIN',
          status: 'ACTIVE',
          OR: [{ staffBrandIds: { isEmpty: true } }, { staffBrandIds: { has: brandId } }],
        },
      }),
    ]);
  return {
    platform: connectors > 0,
    plan: plans > 1 || assignments > 0,
    payout: payoutMethods > 0,
    invoice: missingCompanyDetails(readInvoiceCompany(brand.invoiceSettings, brand.name)).length === 0,
    // A service added on Email services, or the server's own mail settings
    email: mailProviders > 0 || !!process.env.SMTP_HOST || !!process.env.RESEND_API_KEY,
    partner: partners > 0,
    team: staff > 1,
  };
}
