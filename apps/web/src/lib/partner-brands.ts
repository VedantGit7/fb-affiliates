/**
 * A partner's brands (ROL-4). One sign-in, one partner account per brand joined: each with its own
 * code, plan, approval and balance, because another company may be the one paying. Partners see
 * the brands they are in, switch between them, and join another brand from the portal when that
 * brand allows it (staff choose: off, apply for approval, or join at once).
 */
import { msg } from '@fb/i18n';
import { withoutBrand } from './brand-context';
import { brandList } from './brands';
import { syncSignIn } from './partners';
import { prisma } from './prisma';
import { generateReferralCode } from './users';

export interface PartnerBrandsView {
  current: { id: string; name: string; joinFromOtherBrands: string };
  /** The person's accounts, one per brand joined */
  accounts: { brandId: string; brandName: string; status: string; referralCode: string }[];
  /** A team member works in their owner's brand only */
  teamMemberOf: string | null;
  /** May join the brand being looked at now: off, apply or auto; null when they cannot */
  canJoin: 'apply' | 'auto' | null;
  /** Why they cannot, when they cannot and are not in it */
  joinRefused: string | null;
  /** Other open brands they may join from the portal */
  joinable: { id: string; name: string }[];
}

export async function partnerBrands(userId: string, brandId: string): Promise<PartnerBrandsView> {
  const brands = await brandList(prisma);
  const brand = brands.find((b) => b.id === brandId) ?? brands[0];
  const [accounts, membership, user] = await withoutBrand(() =>
    Promise.all([
      prisma.affiliate.findMany({
        where: { userId },
        select: { brandId: true, status: true, referralCode: true, country: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.affiliateMember.findUnique({
        where: { userId },
        select: {
          affiliate: { select: { brandId: true, companyName: true, user: { select: { name: true } } } },
        },
      }),
      prisma.user.findUnique({ where: { id: userId }, select: { role: true } }),
    ]),
  );
  const name = (id: string) => brands.find((b) => b.id === id)?.name ?? id;
  const inIt = accounts.some((a) => a.brandId === brand.id);
  const refusal = await joinRefusal({
    role: user?.role ?? null,
    member: !!membership,
    inIt,
    brandId: brand.id,
    country: accounts[0]?.country ?? null,
  });
  const joinable: { id: string; name: string }[] = [];
  if (user?.role === 'AFFILIATE' && !membership && accounts.length) {
    const full = await prisma.brand.findMany({
      where: {
        isActive: true,
        joinFromOtherBrands: { not: 'off' },
        id: { notIn: accounts.map((a) => a.brandId) },
      },
      select: { id: true, name: true, countries: true },
      orderBy: { createdAt: 'asc' },
    });
    const country = accounts[0]?.country;
    for (const b of full)
      if (!b.countries.length || (country && b.countries.includes(country)))
        joinable.push({ id: b.id, name: b.name });
  }
  return {
    joinable,
    current: { id: brand.id, name: brand.name, joinFromOtherBrands: brand.joinFromOtherBrands },
    accounts: accounts.map((a) => ({
      brandId: a.brandId,
      brandName: name(a.brandId),
      status: a.status,
      referralCode: a.referralCode,
    })),
    teamMemberOf: membership ? (membership.affiliate.companyName ?? membership.affiliate.user.name) : null,
    canJoin: refusal ? null : (brand.joinFromOtherBrands as 'apply' | 'auto'),
    joinRefused: inIt ? null : refusal,
  };
}

async function joinRefusal(p: {
  role: string | null;
  member: boolean;
  inIt: boolean;
  brandId: string;
  country: string | null;
}): Promise<string | null> {
  if (p.inIt) return msg('You are already a partner of this brand');
  if (p.role !== 'AFFILIATE') return msg('Only partners can join a brand');
  if (p.member) return msg('Team members work in their account owner’s brand');
  const brand = await prisma.brand.findUnique({
    where: { id: p.brandId },
    select: { isActive: true, joinFromOtherBrands: true, countries: true },
  });
  if (!brand?.isActive || brand.joinFromOtherBrands === 'off')
    return msg('This brand does not take partners from other brands. Apply on its sign-up page.');
  if (brand.countries.length && (!p.country || !brand.countries.includes(p.country)))
    return msg('This brand does not take partners from your country');
  return null;
}

export class JoinError extends Error {
  constructor(
    message: string,
    readonly status: 403 | 409,
  ) {
    super(message);
  }
}

/**
 * Joins the brand being worked in with a new partner account: a new code, no plan or balance yet,
 * the profile copied from the person's first account. Approved at once when the brand says so,
 * else waiting for staff like any application.
 */
export async function joinBrand(userId: string, brandId: string) {
  const [accounts, membership, user] = await withoutBrand(() =>
    Promise.all([
      prisma.affiliate.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
      prisma.affiliateMember.findUnique({ where: { userId }, select: { id: true } }),
      prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true, name: true } }),
    ]),
  );
  const from = accounts[0];
  const refusal = await joinRefusal({
    role: user.role,
    member: !!membership,
    inIt: accounts.some((a) => a.brandId === brandId),
    brandId,
    country: from?.country ?? null,
  });
  if (refusal) throw new JoinError(refusal, refusal.startsWith('You are already') ? 409 : 403);
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { joinFromOtherBrands: true },
  });
  const auto = brand.joinFromOtherBrands === 'auto';
  return prisma.$transaction(async (tx) => {
    const a = await tx.affiliate.create({
      data: {
        brandId,
        userId,
        referralCode: generateReferralCode(user.name),
        payoutDetails: {},
        country: from?.country ?? null,
        partnerType: from?.partnerType ?? 'INDIVIDUAL',
        companyName: from?.companyName ?? null,
        status: auto ? 'ACTIVE' : 'PENDING',
        statusReason: auto ? 'Joined from another brand' : null,
        ...(auto && { approvedAt: new Date() }),
      },
      select: { id: true, referralCode: true, status: true },
    });
    await syncSignIn(tx, userId, 'ACTIVE');
    return { ...a, auto, name: user.name };
  });
}
