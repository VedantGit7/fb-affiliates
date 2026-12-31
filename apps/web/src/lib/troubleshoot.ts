/**
 * The Troubleshoot page's search (6.71): type what the person or the screenshot gives you (an
 * email address, a name, a partner code, the reference under an error, a promo code, a sale's
 * ID) and get each thing it matches with what happened and what to do. Partners are limited to
 * the staff member's data scope (ROL-3).
 */
import { inScope } from '@/lib/access';
import { prisma } from '@/lib/prisma';
import { type SignInCheck, signInCheck } from '@/lib/sign-in-check';
import {
  cleanEmail,
  cleanRef,
  closeMatch,
  emailHash,
  isFailure,
  outcomeText,
  SIGN_IN_STEPS,
  type SignInStep,
} from '@/lib/sign-in-record';

export interface FoundPerson {
  type: 'person';
  affiliateId: string;
  userId: string;
  name: string;
  email: string;
  code: string;
  status: string;
  why: string;
  check: Pick<SignInCheck, 'verdict' | 'facts' | 'events'> | null;
}
export interface FoundAttempts {
  type: 'attempts';
  why: string;
  emailShown: string | null;
  attempts: {
    at: string;
    step: string;
    outcome: string;
    failure: boolean;
    site: string | null;
    device: string | null;
    ref: string;
  }[];
}
export interface FoundCoupon {
  type: 'coupon';
  code: string;
  state: 'live' | 'paused' | 'ended' | 'used_up' | 'not_started';
  text: string;
  partner: { id: string; name: string; code: string } | null;
  uses: number;
  maxUses: number | null;
}
export interface FoundSale {
  type: 'sale';
  id: string;
  externalId: string;
  kind: string;
  status: string;
  at: string;
  amount: string | null;
  partner: { id: string; name: string; code: string } | null;
  lines: string[];
}
export type Found = FoundPerson | FoundAttempts | FoundCoupon | FoundSale;

const REF = /^[2-9A-HJKMNP-Z]{6}$/;

const money = (cents: number | null, currency: string | null) =>
  cents == null
    ? null
    : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: currency || 'USD' });

async function person(affiliateId: string, why: string, withCheck: boolean): Promise<FoundPerson | null> {
  const a = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: {
      id: true,
      userId: true,
      referralCode: true,
      status: true,
      user: { select: { name: true, email: true } },
    },
  });
  if (!a) return null;
  const c = withCheck ? await signInCheck(a.userId) : null;
  return {
    type: 'person',
    affiliateId: a.id,
    userId: a.userId,
    name: a.user.name,
    email: a.user.email,
    code: a.referralCode,
    status: a.status,
    why,
    check: c && { verdict: c.verdict, facts: c.facts, events: c.events.slice(0, 8) },
  };
}

/** The partner account a sign-in belongs to (their own, or the one they are on the team of) */
async function affiliateOfUser(userId: string): Promise<string | null> {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { affiliates: { select: { id: true }, take: 1 }, membership: { select: { affiliateId: true } } },
  });
  return u?.affiliates[0]?.id ?? u?.membership?.affiliateId ?? null;
}

export async function troubleshoot(qRaw: string, scope: string[] | null): Promise<Found[]> {
  const q = qRaw.trim().slice(0, 200);
  if (q.length < 2) return [];
  const found: Found[] = [];
  const seen = new Set<string>();
  const addPerson = async (affiliateId: string | null, why: string) => {
    if (!affiliateId || seen.has(affiliateId) || !inScope(scope, affiliateId)) return;
    seen.add(affiliateId);
    const p = await person(affiliateId, why, seen.size <= 3);
    if (p) found.push(p);
  };

  // A reference from an error message
  const ref = cleanRef(q);
  if (REF.test(ref)) {
    const e = await prisma.signInEvent.findFirst({ where: { ref }, orderBy: { createdAt: 'desc' } });
    if (e) {
      if (e.userId)
        await addPerson(
          await affiliateOfUser(e.userId),
          `Reference ${ref}: ${outcomeText(e.outcome).toLowerCase()}`,
        );
      else
        found.push({
          type: 'attempts',
          why: `Reference ${ref}: no account is tied to it`,
          emailShown: e.emailShown,
          attempts: [
            {
              at: e.createdAt.toISOString(),
              step: SIGN_IN_STEPS[e.step as SignInStep] ?? e.step,
              outcome: outcomeText(e.outcome),
              failure: isFailure(e.outcome),
              site: e.site,
              device: e.device,
              ref: e.ref,
            },
          ],
        });
    }
  }

  // An email address: its account, the account it most likely meant, and tries with it
  if (q.includes('@')) {
    const email = cleanEmail(q);
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (user) await addPerson(await affiliateOfUser(user.id), 'Their email address');
    else {
      const close = await closeMatch(email);
      if (close)
        await addPerson(
          await affiliateOfUser(close.userId),
          close.why === 'same_inbox'
            ? `No account has ${email}; this account has the same Gmail inbox written differently (${close.email})`
            : `No account has ${email}; this one is a letter or two away (${close.email})`,
        );
      const tries = await prisma.signInEvent.findMany({
        where: { emailHash: emailHash(email) },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });
      if (tries.length || !close)
        found.push({
          type: 'attempts',
          why: tries.length
            ? `Sign-in tries with ${email}, which has no account`
            : `No account and no sign-in tries with ${email}`,
          emailShown: tries[0]?.emailShown ?? null,
          attempts: tries.map((e) => ({
            at: e.createdAt.toISOString(),
            step: SIGN_IN_STEPS[e.step as SignInStep] ?? e.step,
            outcome: outcomeText(e.outcome),
            failure: isFailure(e.outcome),
            site: e.site,
            device: e.device,
            ref: e.ref,
          })),
        });
    }
  }

  // A partner code, a name or part of an email
  const partners = await prisma.affiliate.findMany({
    where: {
      OR: [
        { referralCode: { equals: q, mode: 'insensitive' } },
        { user: { name: { contains: q, mode: 'insensitive' } } },
        { user: { email: { contains: q.toLowerCase() } } },
        { companyName: { contains: q, mode: 'insensitive' } },
      ],
      ...(scope && { id: { in: scope } }),
    },
    select: { id: true, referralCode: true },
    take: 8,
    orderBy: { createdAt: 'desc' },
  });
  for (const p of partners)
    await addPerson(
      p.id,
      p.referralCode.toLowerCase() === q.toLowerCase() ? 'Their partner code' : 'Name or email matches',
    );

  // A promo code
  const coupon = await prisma.coupon.findFirst({
    where: { code: { equals: q, mode: 'insensitive' } },
    select: {
      code: true,
      isActive: true,
      startsAt: true,
      expiresAt: true,
      maxUses: true,
      usedCount: true,
      affiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
    },
  });
  if (coupon && (!coupon.affiliate || inScope(scope, coupon.affiliate.id))) {
    const now = new Date();
    const state: FoundCoupon['state'] = !coupon.isActive
      ? coupon.expiresAt && coupon.expiresAt <= now
        ? 'ended'
        : 'paused'
      : coupon.expiresAt && coupon.expiresAt <= now
        ? 'ended'
        : coupon.maxUses != null && coupon.usedCount >= coupon.maxUses
          ? 'used_up'
          : coupon.startsAt && coupon.startsAt > now
            ? 'not_started'
            : 'live';
    const TEXT: Record<FoundCoupon['state'], string> = {
      live: 'Live: a sale with this code is credited to its partner.',
      paused:
        'Paused: sales with it are not credited by the code; they fall back to the link or referral code.',
      ended:
        'Ended: sales with it are not credited by the code; they fall back to the link or referral code.',
      used_up: 'Used up: it reached its most uses, so later sales fall back to the link or referral code.',
      not_started: 'Not started yet: it starts working on its start date.',
    };
    found.push({
      type: 'coupon',
      code: coupon.code,
      state,
      text: TEXT[state],
      partner: coupon.affiliate
        ? { id: coupon.affiliate.id, name: coupon.affiliate.user.name, code: coupon.affiliate.referralCode }
        : null,
      uses: coupon.usedCount,
      maxUses: coupon.maxUses,
    });
  }

  // A sale or other event, by our ID or the platform's
  if (/^[\w:.-]{4,120}$/.test(q)) {
    const events = await prisma.platformEvent.findMany({
      where: { OR: [{ id: q }, { externalId: q }, { orderId: q }] },
      orderBy: { occurredAt: 'desc' },
      take: 5,
      include: {
        affiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
        commissions: { select: { status: true, amountCents: true } },
        trader: {
          select: {
            attributionLog: {
              orderBy: { effectiveAt: 'desc' },
              take: 1,
              select: { reason: true, method: true },
            },
          },
        },
      },
    });
    for (const e of events) {
      if (e.affiliateId && !inScope(scope, e.affiliateId)) continue;
      const lines: string[] = [];
      lines.push(`Status: ${e.status.toLowerCase()}${e.error ? ` (${e.error})` : ''}.`);
      if (e.affiliate) lines.push(`Credited to ${e.affiliate.user.name} (${e.affiliate.referralCode}).`);
      else lines.push('Not credited to any partner.');
      const why = e.trader?.attributionLog[0];
      if (why?.reason) lines.push(`Why: ${why.reason}.`);
      if (e.coupon) lines.push(`Promo code sent with it: ${e.coupon}.`);
      if (e.reviewStatus) lines.push(`Fraud review: ${e.reviewStatus.toLowerCase()}.`);
      if (e.commissions.length)
        lines.push(
          `Commissions: ${e.commissions.map((c) => `${money(c.amountCents, 'USD')} ${c.status.toLowerCase()}`).join(', ')}.`,
        );
      found.push({
        type: 'sale',
        id: e.id,
        externalId: e.externalId,
        kind: e.type.toLowerCase().replaceAll('_', ' '),
        status: e.status,
        at: e.occurredAt.toISOString(),
        amount: money(e.amountCents, e.currency),
        partner: e.affiliate
          ? { id: e.affiliate.id, name: e.affiliate.user.name, code: e.affiliate.referralCode }
          : null,
        lines,
      });
    }
  }
  return found;
}
