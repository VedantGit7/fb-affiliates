/**
 * Who is asking for their apps (APP-1): a partner, a partner’s team member, or staff in the back
 * office; and whether staff are signed in as the partner (then no outside script loads).
 */
import type { NextRequest } from 'next/server';
import type { Person } from './apps';
import type { requireAffiliate } from './payments';
import { IMPERSONATOR_HEADER, staffContext } from './permissions';
import { prisma } from './prisma';

type Partner = Exclude<Awaited<ReturnType<typeof requireAffiliate>>, { response: Response }>;

/** The partner (or team member) from `requireAffiliate`, as a person for the apps */
export async function partnerPerson(request: NextRequest, me: Partner): Promise<{ person: Person }> {
  const userId = request.headers.get('x-user-id') ?? me.affiliate.userId;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
  return {
    person: {
      userId,
      name: me.name,
      email: me.email,
      locale: user?.locale ?? 'en',
      affiliateId: me.affiliate.id,
      viewer: {
        kind: me.memberId ? 'team' : 'partners',
        country: me.affiliate.country,
        impersonated: !!request.headers.get(IMPERSONATOR_HEADER),
      },
    },
  };
}

export async function staffPerson(request: NextRequest): Promise<Person | null> {
  const userId = staffContext(request)?.userId;
  if (!userId) return null;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true, locale: true },
  });
  if (!user) return null;
  return {
    userId,
    name: user.name,
    email: user.email,
    locale: user.locale,
    affiliateId: null,
    viewer: { kind: 'staff', country: null, impersonated: false },
  };
}
