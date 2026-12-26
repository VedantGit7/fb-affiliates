/**
 * Network mode (P4 steps 4.10 and 4.11): everything the Network screen lists. Advertisers, offers,
 * the offer categories, the brand's lists (advertiser statuses and fields), what advertisers see
 * in their portal, the advertiser invoice settings and how many partner requests wait.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { advertiserPortalSettings, money2, networkLists } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'network.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const [lists, portal, pending, categories, advertisers, offers, brand] = await Promise.all([
    networkLists(),
    advertiserPortalSettings(),
    prisma.offerApplication.count({ where: { status: 'PENDING' } }),
    prisma.offerCategory.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { offers: true } } },
    }),
    prisma.advertiser.findMany({
      orderBy: { name: 'asc' },
      include: {
        _count: { select: { offers: true } },
        contacts: { where: { isPrimary: true }, take: 1, select: { name: true, email: true } },
      },
    }),
    prisma.offer.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        advertiser: { select: { id: true, name: true } },
        category: { select: { id: true, name: true } },
        _count: { select: { goals: true, access: true } },
      },
    }),
    prisma.brand.findUniqueOrThrow({ where: { id: brandNow() }, select: { baseCurrency: true } }),
  ]);
  return NextResponse.json({
    currency: brand.baseCurrency,
    statuses: lists.statuses,
    fields: lists.fields,
    // What advertisers see and the invoice settings (NET-1, NET-6), and partners' waiting requests
    ...portal,
    pendingRequests: pending,
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      sortOrder: c.sortOrder,
      offers: c._count.offers,
    })),
    advertisers: advertisers.map((a) => ({
      id: a.id,
      name: a.name,
      companyName: a.companyName,
      status: a.status,
      offers: a._count.offers,
      contact: a.contacts[0] ?? null,
      dailyCap: a.dailyCap,
      monthlyCap: a.monthlyCap,
      monthlyBudget: money2(a.monthlyBudgetCents),
    })),
    offers: offers.map((o) => ({
      id: o.id,
      name: o.name,
      status: o.status,
      visibility: o.visibility,
      advertiser: o.advertiser,
      category: o.category,
      countries: o.countries,
      goals: o._count.goals,
      partnersLetIn: o._count.access,
    })),
  });
}
