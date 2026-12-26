/**
 * An advertiser's own portal (NET-1): who is asking, and what they may see. An advertiser login
 * sees only its own advertiser's offers, results and invoices, in its advertiser's brand, and
 * only what staff chose to show (network settings: partner, country, refused results, caps,
 * trader ids). It never sees what partners are paid or the margin.
 */
import { networkCapUse } from '@fb/engine';
import { readAdvertiserSees } from '@fb/shared/offers';
import { reportTimeZone } from '@fb/stats';
import { NextResponse } from 'next/server';
import { withBrand, withoutBrand } from '@/lib/brand-context';
import { USER_ID_HEADER, USER_ROLE_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export interface AdvertiserCaller {
  userId: string;
  advertiser: { id: string; name: string; brandId: string };
}

/** The advertiser of the signed-in advertiser login, or the refusal */
async function callerOf(request: Request): Promise<AdvertiserCaller | { response: NextResponse }> {
  const userId = request.headers.get(USER_ID_HEADER);
  if (!userId || request.headers.get(USER_ROLE_HEADER) !== 'ADVERTISER')
    return { response: NextResponse.json({ error: 'Advertiser access required' }, { status: 403 }) };
  const login = await withoutBrand(() =>
    prisma.advertiserUser.findUnique({
      where: { userId },
      select: { advertiser: { select: { id: true, name: true, brandId: true } } },
    }),
  );
  if (!login)
    return { response: NextResponse.json({ error: 'Advertiser access required' }, { status: 403 }) };
  return { userId, advertiser: login.advertiser };
}

/** Runs an advertiser route in the advertiser's brand, for its own advertiser only. */
export function advertiserRoute<C>(
  fn: (request: Request, me: AdvertiserCaller, ctx: C) => Promise<Response>,
) {
  return async (request: Request, ctx: C): Promise<Response> => {
    const me = await callerOf(request);
    if ('response' in me) return me.response;
    return withBrand(me.advertiser.brandId, () => fn(request, me, ctx));
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The period asked for (days, UTC), the last 30 days when none */
export function periodOf(url: URL) {
  const q = url.searchParams;
  const from = DAY.test(q.get('from') ?? '')
    ? new Date(`${q.get('from')}T00:00:00Z`)
    : new Date(new Date().setUTCHours(0, 0, 0, 0) - 29 * 86_400_000);
  const toExclusive = DAY.test(q.get('to') ?? '')
    ? new Date(new Date(`${q.get('to')}T00:00:00Z`).getTime() + 86_400_000)
    : new Date(new Date().setUTCHours(0, 0, 0, 0) + 86_400_000);
  return { from, toExclusive };
}

/** The portal's overview: offers with what each goal costs, caps, totals and results. */
export async function advertiserOverview(me: AdvertiserCaller, from: Date, toExclusive: Date) {
  const advertiserId = me.advertiser.id;
  const [brand, network, offers, rows] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: me.advertiser.brandId }, select: { baseCurrency: true } }),
    prisma.networkSettings.findUnique({
      where: { brandId: me.advertiser.brandId },
      select: { advertiserSees: true },
    }),
    prisma.offer.findMany({
      where: { advertiserId, status: { not: 'ARCHIVED' } },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        status: true,
        countries: true,
        dailyCap: true,
        monthlyCap: true,
        monthlyBudgetCents: true,
        goals: {
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
          select: { key: true, name: true, advertiserType: true, advertiserValue: true },
        },
      },
    }),
    prisma.networkConversion.findMany({
      where: { advertiserId, occurredAt: { gte: from, lt: toExclusive } },
      orderBy: { occurredAt: 'desc' },
      take: 1000,
      select: {
        id: true,
        occurredAt: true,
        status: true,
        note: true,
        advertiserCents: true,
        advertiserReversedCents: true,
        invoiceId: true,
        offer: { select: { id: true, name: true } },
        goal: { select: { key: true, name: true } },
        affiliate: { select: { referralCode: true, companyName: true, user: { select: { name: true } } } },
        event: { select: { traderExternalId: true, trader: { select: { country: true } } } },
      },
    }),
  ]);
  const sees = readAdvertiserSees(network?.advertiserSees);
  const zone = await reportTimeZone(prisma, me.advertiser.brandId);
  const now = new Date();
  const capsOf = async (where: { offerId?: string; advertiserId?: string }) =>
    sees.caps ? await networkCapUse(prisma, where, now, zone) : null;
  const shown = rows.filter((r) => sees.refused || r.status === 'APPROVED' || r.status === 'REVERSED');
  const charged = (r: (typeof rows)[number]) =>
    r.status === 'APPROVED' || r.status === 'REVERSED' ? r.advertiserCents - r.advertiserReversedCents : 0;
  const byOffer = new Map<string, { offer: string; goal: string; results: number; cents: number }>();
  for (const r of rows) {
    if (r.status !== 'APPROVED' && r.status !== 'REVERSED') continue;
    const k = `${r.offer.id}:${r.goal.key}`;
    const g = byOffer.get(k) ?? { offer: r.offer.name, goal: r.goal.name, results: 0, cents: 0 };
    g.results += 1;
    g.cents += charged(r);
    byOffer.set(k, g);
  }
  return {
    advertiser: { id: me.advertiser.id, name: me.advertiser.name },
    currency: brand.baseCurrency,
    sees,
    totals: {
      results: rows.filter((r) => r.status === 'APPROVED' || r.status === 'REVERSED').length,
      chargedCents: rows.reduce((s, r) => s + charged(r), 0),
      notCharged: rows.filter((r) => r.status === 'OVER_CAP' || r.status === 'REFUSED').length,
    },
    byGoal: [...byOffer.values()].sort((a, b) => b.cents - a.cents),
    offers: await Promise.all(
      offers.map(async (o) => ({
        id: o.id,
        name: o.name,
        status: o.status,
        countries: o.countries,
        goals: o.goals.map((g) => ({
          key: g.key,
          name: g.name,
          type: g.advertiserType,
          value: Number(g.advertiserValue),
        })),
        caps: sees.caps
          ? {
              daily: o.dailyCap,
              monthly: o.monthlyCap,
              monthlyBudgetCents: o.monthlyBudgetCents,
              use: await capsOf({ offerId: o.id }),
            }
          : null,
      })),
    ),
    caps: sees.caps ? await capsOf({ advertiserId }) : null,
    results: shown.slice(0, 500).map((r) => ({
      id: r.id,
      occurredAt: r.occurredAt,
      status: r.status,
      note: sees.refused && (r.status === 'OVER_CAP' || r.status === 'REFUSED') ? r.note : null,
      offer: r.offer.name,
      goal: r.goal.name,
      chargedCents: charged(r),
      refunded: r.advertiserReversedCents > 0,
      invoiced: !!r.invoiceId,
      partner:
        sees.partner === 'code'
          ? r.affiliate.referralCode
          : sees.partner === 'name'
            ? (r.affiliate.companyName ?? r.affiliate.user.name)
            : null,
      country: sees.country ? (r.event.trader?.country ?? null) : null,
      trader: sees.trader ? r.event.traderExternalId : null,
    })),
  };
}
