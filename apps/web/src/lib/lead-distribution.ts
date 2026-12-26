/**
 * Lead distributions (LEAD-3) for the staff screens: the input staff send, its checks, and the
 * view with each rule's counts for today, read the same way the worker reads them.
 */
import { routingFacts } from '@fb/ingest';
import { parseCountryList } from '@fb/shared/countries';
import {
  DISTRIBUTION_TEXTS,
  distributionTextsProblem,
  MAX_ROUTES,
  routesProblem,
  WAIT_HOURS,
  WHEN_NOBODY,
} from '@fb/shared/lead-distribution';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';

const cap = z.number().int().min(0, 'A cap is 0 or more').max(1_000_000).nullable();

export const distributionInput = z
  .object({
    name: z.string().trim().min(1, 'Give it a name').max(80, 'At most 80 characters'),
    whenNobody: z.enum(WHEN_NOBODY),
    waitHours: z
      .number()
      .int()
      .min(WAIT_HOURS.min, `Wait ${WAIT_HOURS.min} to ${WAIT_HOURS.max} hours`)
      .max(WAIT_HOURS.max, `Wait ${WAIT_HOURS.min} to ${WAIT_HOURS.max} hours`),
    refuseNoRoute: z.boolean(),
    texts: z.unknown(),
    routes: z
      .array(
        z
          .object({
            id: z.string().max(40).optional(),
            targetOfferId: z.string().min(1, 'Choose the offer it sends to').max(40),
            priority: z.number().int(),
            weight: z.number().int(),
            countries: z.array(z.string()).max(250),
            schedule: z.unknown().nullable(),
            dailyCap: cap,
            monthlyCap: cap,
            active: z.boolean(),
          })
          .strict(),
      )
      .max(MAX_ROUTES, `At most ${MAX_ROUTES} rules`),
  })
  .strict();
export type DistributionInput = z.infer<typeof distributionInput>;

/** Checks the rules and the texts; returns the rules as they are stored */
export async function distributionProblem(v: DistributionInput, brandId: string) {
  const textProblem = distributionTextsProblem(v.texts ?? {});
  if (textProblem) return { problem: textProblem } as const;
  const routes = v.routes.map((r) => {
    const c = parseCountryList(r.countries);
    return { ...r, countries: c.codes, bad: c.bad };
  });
  const badCountry = routes.find((r) => r.bad.length);
  if (badCountry) return { problem: `Not a country: ${badCountry.bad[0]}` } as const;
  const p = routesProblem(routes);
  if (p) return { problem: p } as const;
  const targets = await prisma.offer.findMany({
    where: { id: { in: routes.map((r) => r.targetOfferId) }, brandId },
    select: { id: true, leadProduct: { select: { id: true } } },
  });
  for (const [i, r] of routes.entries()) {
    const t = targets.find((x) => x.id === r.targetOfferId);
    if (!t) return { problem: `Rule ${i + 1}: there is no such offer` } as const;
    if (!t.leadProduct) return { problem: `Rule ${i + 1}: set up leads on that offer first` } as const;
  }
  return { routes: routes.map(({ bad: _b, ...r }) => r) } as const;
}

const texts = (raw: unknown) => {
  const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, string>>;
  return Object.fromEntries(Object.keys(DISTRIBUTION_TEXTS).map((k) => [k, t[k] ?? {}]));
};

/** A distribution with its rules, each with today's counts and whether its offer takes leads now */
export async function distributionView(id: string, now = new Date()) {
  const d = await prisma.leadDistribution.findUnique({
    where: { id },
    include: {
      routes: { orderBy: [{ priority: 'asc' }, { position: 'asc' }] },
      products: { select: { offer: { select: { id: true, name: true } } } },
    },
  });
  if (!d) return null;
  const facts = await routingFacts(prisma, id, now);
  return {
    id: d.id,
    name: d.name,
    whenNobody: d.whenNobody,
    waitHours: d.waitHours,
    refuseNoRoute: d.refuseNoRoute,
    texts: texts(d.texts),
    updatedAt: d.updatedAt,
    usedBy: d.products.map((p) => p.offer),
    routes: d.routes.map((r) => {
      const f = facts?.routes.find((x) => x.rule.id === r.id);
      return {
        id: r.id,
        targetOfferId: r.targetOfferId,
        targetName: f?.targetName ?? null,
        advertiserName: f?.advertiserName ?? null,
        priority: r.priority,
        weight: r.weight,
        countries: r.countries,
        schedule: r.schedule ?? null,
        dailyCap: r.dailyCap,
        monthlyCap: r.monthlyCap,
        active: r.active,
        targetReady: f?.targetReady ?? false,
        chosenToday: f?.chosenToday ?? 0,
        heldToday: f?.heldToday ?? 0,
        heldMonth: f?.heldMonth ?? 0,
      };
    }),
  };
}

/** Offers a rule may send to: offers of the brand with a lead setup */
export async function routeTargets(brandId: string) {
  const offers = await prisma.offer.findMany({
    where: { brandId, leadProduct: { isNot: null } },
    select: {
      id: true,
      name: true,
      status: true,
      advertiser: { select: { name: true } },
      leadProduct: { select: { forward: true, url: true, enabled: true, distributionId: true } },
    },
    orderBy: { name: 'asc' },
  });
  return offers.map((o) => ({
    id: o.id,
    name: o.name,
    advertiser: o.advertiser.name,
    forwards: !!(
      o.status === 'ACTIVE' &&
      o.leadProduct?.enabled &&
      o.leadProduct.forward &&
      o.leadProduct.url
    ),
    routed: !!o.leadProduct?.distributionId,
  }));
}
