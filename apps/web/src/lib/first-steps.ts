/**
 * A new partner's first steps on their dashboard (6.68): what they need before they can earn and be
 * paid. Each step ticks itself off from their own data; they can also mark a step done, and hide
 * the list. Only the partner themself sees it (not their team members). The texts are in the
 * portal (components/affiliate/first-steps.tsx), where they are translated.
 */
import { prisma } from '@/lib/prisma';

export const FIRST_STEP_KEYS = ['payout', 'documents', 'link', 'trader', 'security'] as const;
export type FirstStepKey = (typeof FIRST_STEP_KEYS)[number];

export interface FirstStepsState {
  hidden: boolean;
  done: FirstStepKey[];
}

export function readFirstSteps(raw: unknown): FirstStepsState {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const done = Array.isArray(o.done)
    ? o.done.filter((k): k is FirstStepKey => (FIRST_STEP_KEYS as readonly string[]).includes(k))
    : [];
  return { hidden: o.hidden === true, done: [...new Set(done)] };
}

export async function firstStepsView(affiliateId: string, userId: string) {
  const [a, payoutAccounts, links, traders, user] = await Promise.all([
    prisma.affiliate.findUniqueOrThrow({
      where: { id: affiliateId },
      select: { firstSteps: true, complianceState: true },
    }),
    prisma.affiliatePayoutAccount.count({ where: { affiliateId } }),
    prisma.shortLink.count({ where: { affiliateId } }),
    prisma.trader.count({ where: { affiliateId } }),
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { twoFactorEnabled: true } }),
  ]);
  const state = readFirstSteps(a.firstSteps);
  const auto: Record<FirstStepKey, boolean> = {
    payout: payoutAccounts > 0,
    documents: a.complianceState !== 'ACTION_NEEDED',
    link: links > 0,
    trader: traders > 0,
    security: user.twoFactorEnabled,
  };
  const steps = FIRST_STEP_KEYS.map((key) => ({
    key,
    auto: auto[key],
    marked: state.done.includes(key),
    done: auto[key] || state.done.includes(key),
  }));
  return { hidden: state.hidden, done: steps.filter((s) => s.done).length, total: steps.length, steps };
}
