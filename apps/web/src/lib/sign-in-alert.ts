/**
 * Staff hear when a partner cannot get in (6.71), before the partner has to write: when someone's
 * failed sign-in steps in 30 minutes reach the brand's signInAlertFailures (0: never), and when
 * someone asks for help from the sign-in page. Once a day per person; to staff who may manage
 * that partner (affiliates.manage, in their data scope).
 */
import { logger } from '@fb/telemetry/log';
import { tellStaffOf } from '@/lib/notify';
import { prisma } from '@/lib/prisma';
import { isFailure, OUTCOMES, outcomeText } from '@/lib/sign-in-record';

const log = logger('sign-in-alert');

const FAILURES = Object.entries(OUTCOMES)
  .filter(([, o]) => o.failure)
  .map(([k]) => k);

/** The partner account a person signs in to: their own, or the one they are a team member of */
export async function partnerOf(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      name: true,
      email: true,
      role: true,
      brandId: true,
      affiliates: { select: { id: true, brandId: true }, take: 5 },
      membership: { select: { affiliateId: true } },
    },
  });
  if (!user || user.role !== 'AFFILIATE') return null;
  const own = user.affiliates.find((a) => a.brandId === user.brandId) ?? user.affiliates[0];
  const affiliateId = own?.id ?? user.membership?.affiliateId ?? null;
  return affiliateId
    ? { affiliateId, name: user.name || user.email, brandId: user.brandId, member: !own }
    : null;
}

const today = () => new Date().toISOString().slice(0, 10);

export async function alertIfStuck(userId: string): Promise<void> {
  try {
    const p = await partnerOf(userId);
    if (!p) return;
    const brand = await prisma.brand.findUnique({
      where: { id: p.brandId },
      select: { signInAlertFailures: true },
    });
    const limit = brand?.signInAlertFailures ?? 5;
    if (!limit) return;
    const since = new Date(Date.now() - 30 * 60_000);
    const recent = await prisma.signInEvent.findMany({
      where: { userId, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      select: { outcome: true },
      take: 50,
    });
    // A success since clears it: they got in
    const lastOk = recent.findIndex((e) => !isFailure(e.outcome) && e.outcome !== 'code_sent');
    const failures = (lastOk === -1 ? recent : recent.slice(0, lastOk)).filter((e) =>
      FAILURES.includes(e.outcome),
    );
    if (failures.length < limit) return;
    await tellStaffOf({
      permission: 'affiliates.manage',
      affiliateId: p.affiliateId,
      brandId: p.brandId,
      category: 'sign_in_trouble',
      kind: 'staff.sign_in_trouble',
      title: `${p.name} cannot sign in`,
      body: `${failures.length} failed tries in 30 minutes. Last: ${outcomeText(failures[0].outcome)}.`,
      url: `/admin/partners/${p.affiliateId}?tab=access`,
      dedupeKey: `sign-in-trouble:${userId}:${today()}`,
    });
  } catch (e) {
    log.error('staff could not be told about a sign-in problem', e);
  }
}

/** Someone asked for help on the sign-in page: staff get it with the diagnosis's first line */
export async function tellStaffHelpAsked(input: {
  userId: string;
  verdict: string;
  problem: string;
  ref: string;
}): Promise<void> {
  try {
    const p = await partnerOf(input.userId);
    if (!p) return;
    await tellStaffOf({
      permission: 'affiliates.manage',
      affiliateId: p.affiliateId,
      brandId: p.brandId,
      category: 'sign_in_trouble',
      kind: 'staff.sign_in_help',
      title: `${p.name} asks for help signing in`,
      body: `“${input.problem}” · Check: ${input.verdict} · Ref ${input.ref}`.slice(0, 480),
      url: `/admin/partners/${p.affiliateId}?tab=access`,
      dedupeKey: `sign-in-help:${input.userId}:${today()}`,
    });
  } catch (e) {
    log.error('staff could not be told about a help request', e);
  }
}
