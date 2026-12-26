/**
 * Lead distribution (LEAD-3) and lead reports (LEAD-5), with the database.
 *
 * `routingFacts` reads what the decision needs: each rule, whether its target offer takes leads,
 * its calling hours, and how many leads it was chosen for and holds today and this month. The
 * worker (`routeLead`) and the staff simulator (`simulateRoute`) both read the facts with it and
 * decide with `planRoute` from @fb/shared, so the simulator shows what the worker does.
 *
 * Routing takes a lock per distribution, so two workers never both fill a rule's last place.
 */
import { Prisma, type PrismaClient } from '@fb/db';
import {
  anyRouteFor,
  distributionText,
  type LeadReportGroup,
  type LeadReportRow,
  type Plan,
  type PlanJson,
  planRoute,
  planToJson,
  type RouteFacts,
  type RouteRule,
} from '@fb/shared/lead-distribution';
import { DEFAULT_SCHEDULE, type LeadSchedule, readLeadStatuses } from '@fb/shared/leads';
import { readStatuses } from '@fb/shared/offers';
import { dayStart, zonedNow } from '@fb/shared/time-zone';

type Db = PrismaClient | Prisma.TransactionClient;

const isSchedule = (v: unknown): v is LeadSchedule =>
  !!v && typeof v === 'object' && typeof (v as { mode?: unknown }).mode === 'string';
const scheduleOf = (v: unknown): LeadSchedule =>
  isSchedule(v) ? { ...DEFAULT_SCHEDULE, ...v } : DEFAULT_SCHEDULE;

/** The start of the brand's next day and next month, when caps open again */
export function periodEnds(now: Date, zone: string) {
  const local = zonedNow(now, zone);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  const d = local.getUTCDate();
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  return {
    day: dayStart(iso(Date.UTC(y, m, d)), zone),
    month: dayStart(iso(Date.UTC(y, m, 1)), zone),
    dayEndsAt: dayStart(iso(Date.UTC(y, m, d + 1)), zone),
    monthEndsAt: dayStart(iso(Date.UTC(y, m + 1, 1)), zone),
  };
}

export interface RoutingFacts {
  distribution: {
    id: string;
    brandId: string;
    name: string;
    whenNobody: string;
    waitHours: number;
    refuseNoRoute: boolean;
    texts: unknown;
  };
  routes: (RouteFacts & { targetName: string; advertiserName: string })[];
  dayEndsAt: Date;
  monthEndsAt: Date;
}

/** Everything the decision needs about a distribution at `now` */
export async function routingFacts(db: Db, distributionId: string, now: Date): Promise<RoutingFacts | null> {
  const d = await db.leadDistribution.findUnique({
    where: { id: distributionId },
    include: {
      brand: { select: { timeZone: true, networkSettings: { select: { advertiserStatuses: true } } } },
      routes: {
        include: {
          targetOffer: {
            select: {
              name: true,
              status: true,
              leadProduct: { select: { enabled: true, forward: true, url: true, schedule: true } },
              advertiser: { select: { name: true, status: true } },
            },
          },
        },
      },
    },
  });
  if (!d) return null;
  const { day, month, dayEndsAt, monthEndsAt } = periodEnds(now, d.brand.timeZone);
  const statuses = readStatuses(d.brand.networkSettings?.advertiserStatuses);
  const ids = d.routes.map((r) => r.id);
  // Leads each rule holds (being sent, sent, being checked) this month and today, and the
  // leads it was chosen for today (any outcome), in two queries
  const held = ids.length
    ? await db.$queryRaw<{ route_id: string; month: number; today: number }[]>`
        SELECT route_id, COUNT(*)::int AS month, COUNT(*) FILTER (WHERE routed_at >= ${day})::int AS today
        FROM leads WHERE route_id IN (${Prisma.join(ids)}) AND routed_at >= ${month}
          AND state IN ('QUEUED', 'SENDING', 'SENT', 'UNCLEAR')
        GROUP BY route_id`
    : [];
  const chosen = ids.length
    ? await db.$queryRaw<{ route_id: string; n: number }[]>`
        SELECT route_id, COUNT(*)::int AS n FROM lead_routings
        WHERE route_id IN (${Prisma.join(ids)}) AND outcome = 'chosen' AND created_at >= ${day}
        GROUP BY route_id`
    : [];
  const routes = d.routes.map((r) => {
    const t = r.targetOffer;
    const p = t.leadProduct;
    const advertiserActive = statuses.find((s) => s.key === t.advertiser.status)?.active ?? false;
    const rule: RouteRule = {
      id: r.id,
      targetOfferId: r.targetOfferId,
      priority: r.priority,
      weight: r.weight,
      countries: r.countries,
      schedule: isSchedule(r.schedule) ? scheduleOf(r.schedule) : null,
      dailyCap: r.dailyCap,
      monthlyCap: r.monthlyCap,
      active: r.active,
      position: r.position,
    };
    const h = held.find((x) => x.route_id === r.id);
    return {
      rule,
      targetReady: t.status === 'ACTIVE' && advertiserActive && !!p?.enabled && !!p.forward && !!p.url,
      targetSchedule: scheduleOf(p?.schedule),
      chosenToday: chosen.find((x) => x.route_id === r.id)?.n ?? 0,
      heldToday: h?.today ?? 0,
      heldMonth: h?.month ?? 0,
      targetName: t.name,
      advertiserName: t.advertiser.name,
    };
  });
  return {
    distribution: {
      id: d.id,
      brandId: d.brandId,
      name: d.name,
      whenNobody: d.whenNobody,
      waitHours: d.waitHours,
      refuseNoRoute: d.refuseNoRoute,
      texts: d.texts,
    },
    routes,
    dayEndsAt,
    monthEndsAt,
  };
}

const lockDistribution = (tx: Prisma.TransactionClient, id: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lead-distribution:${id}`}))`;

/** Rules this lead was sent to that did not take it */
async function triedRoutes(db: Db, leadId: string): Promise<Set<string>> {
  const rows = await db.leadRouting.findMany({
    where: { leadId, outcome: { in: ['rejected', 'failed'] }, routeId: { not: null } },
    select: { routeId: true },
  });
  return new Set(rows.map((r) => r.routeId as string));
}

/** At intake: may a lead from this country be routed at all? (the distribution's choice) */
export async function routeRefusal(
  db: Db,
  distributionId: string,
  country: string | null,
  language: string | null,
  now: Date,
): Promise<string | null> {
  const f = await routingFacts(db, distributionId, now);
  if (!f) return distributionText({}, 'no_route', language);
  if (!f.distribution.refuseNoRoute || anyRouteFor(f.routes, country)) return null;
  return distributionText(f.distribution.texts, 'no_route', language);
}

export type RouteResult =
  | { kind: 'chosen'; routeId: string; targetOfferId: string; plan: Plan }
  | { kind: 'wait'; until: Date; plan: Plan }
  | { kind: 'nobody'; note: string; plan: Plan | null };

/**
 * The worker: chooses a rule for a queued lead of a distribution and writes the decision down.
 * Call inside the transaction that claims the lead.
 */
export async function routeLead(
  tx: Prisma.TransactionClient,
  lead: {
    id: string;
    brandId: string;
    distributionId: string;
    country: string | null;
    language: string | null;
    waitingSince: Date | null;
  },
  now: Date,
): Promise<RouteResult> {
  await lockDistribution(tx, lead.distributionId);
  const facts = await routingFacts(tx, lead.distributionId, now);
  const tried = await triedRoutes(tx, lead.id);
  const log = (
    outcome: string,
    plan: Plan | null,
    extra: Prisma.LeadRoutingUncheckedCreateInput | object = {},
  ) =>
    tx.leadRouting.create({
      data: {
        brandId: lead.brandId,
        leadId: lead.id,
        outcome,
        plan: plan ? (planToJson(plan) as unknown as Prisma.InputJsonObject) : {},
        createdAt: now,
        ...extra,
      },
    });
  if (!facts) {
    const note = distributionText({}, 'nobody', lead.language);
    await log('nobody', null, { reason: 'The distribution no longer exists' });
    return { kind: 'nobody', note, plan: null };
  }
  const plan = planRoute({
    routes: facts.routes,
    country: lead.country,
    now,
    tried,
    dayEndsAt: facts.dayEndsAt,
    monthEndsAt: facts.monthEndsAt,
  });
  if (plan.chosen) {
    await log('chosen', plan, { routeId: plan.chosen.routeId, targetOfferId: plan.chosen.targetOfferId });
    return { kind: 'chosen', routeId: plan.chosen.routeId, targetOfferId: plan.chosen.targetOfferId, plan };
  }
  const since = lead.waitingSince ?? now;
  const limit = new Date(since.getTime() + facts.distribution.waitHours * 3_600_000);
  if (facts.distribution.whenNobody === 'wait' && plan.nextOpening && plan.nextOpening <= limit) {
    // Log the wait once, not at every look
    if (!lead.waitingSince)
      await log('waiting', plan, { reason: `Waits until ${plan.nextOpening.toISOString()}` });
    return { kind: 'wait', until: plan.nextOpening, plan };
  }
  const note = distributionText(facts.distribution.texts, 'nobody', lead.language);
  await log('nobody', plan, { reason: note });
  return { kind: 'nobody', note, plan };
}

export interface SimulatedStep {
  plan: PlanJson;
  /** What happens to the lead at this step */
  result: 'chosen' | 'wait' | 'nobody';
  until?: string;
}

/**
 * Staff: where a lead from `country` would go at `at`, and why, with today's counts. If the chosen
 * advertiser turned it down, the next step shows where it would go then, and so on.
 */
export async function simulateRoute(
  db: Db,
  args: { distributionId: string; country: string | null; at?: Date; tried?: string[] },
): Promise<{ facts: RoutingFacts; steps: SimulatedStep[] } | null> {
  const now = args.at ?? new Date();
  const facts = await routingFacts(db, args.distributionId, now);
  if (!facts) return null;
  const tried = new Set(args.tried ?? []);
  const steps: SimulatedStep[] = [];
  for (let i = 0; i <= facts.routes.length; i++) {
    const plan = planRoute({
      routes: facts.routes,
      country: args.country,
      now,
      tried,
      dayEndsAt: facts.dayEndsAt,
      monthEndsAt: facts.monthEndsAt,
    });
    if (plan.chosen) {
      steps.push({ plan: planToJson(plan), result: 'chosen' });
      tried.add(plan.chosen.routeId);
      continue;
    }
    const waits =
      facts.distribution.whenNobody === 'wait' &&
      plan.nextOpening &&
      plan.nextOpening.getTime() <= now.getTime() + facts.distribution.waitHours * 3_600_000;
    steps.push({
      plan: planToJson(plan),
      result: waits ? 'wait' : 'nobody',
      ...(waits && plan.nextOpening && { until: plan.nextOpening.toISOString() }),
    });
    break;
  }
  return { facts, steps };
}

// ─── Reports (LEAD-5) ──────────────────────────────────────────────────

/**
 * Leads received from `from` (included) to `to` (not included), per partner, offer or advertiser.
 * The advertiser of a lead is the one of the offer it was last sent with (the offer it was sent
 * to, without a distribution). Sales are leads with a status whose meaning is "a sale".
 */
export async function leadReport(
  db: Db,
  args: {
    brandId: string;
    from: Date;
    to: Date;
    by: LeadReportGroup;
    affiliateId?: string | null;
    offerIds?: string[] | null;
  },
): Promise<LeadReportRow[]> {
  const s = await db.leadSettings.findUnique({
    where: { brandId: args.brandId },
    select: { statuses: true },
  });
  const sales = readLeadStatuses(s?.statuses)
    .filter((x) => x.kind === 'converted')
    .map((x) => x.key);
  const salesList = sales.length ? Prisma.join(sales) : Prisma.sql`NULL`;
  const mine = args.affiliateId ? Prisma.sql`AND l.affiliate_id = ${args.affiliateId}` : Prisma.empty;
  const offers =
    args.offerIds && args.offerIds.length
      ? Prisma.sql`AND l.offer_id IN (${Prisma.join(args.offerIds)})`
      : Prisma.empty;
  const key =
    args.by === 'partner'
      ? Prisma.sql`l.affiliate_id`
      : args.by === 'offer'
        ? Prisma.sql`l.offer_id`
        : Prisma.sql`o.advertiser_id`;
  const name =
    args.by === 'partner'
      ? Prisma.sql`MIN(a.referral_code)`
      : args.by === 'offer'
        ? Prisma.sql`MIN(eo.name)`
        : Prisma.sql`MIN(ad.name)`;
  const rows = await db.$queryRaw<
    {
      key: string;
      name: string | null;
      received: number;
      accepted: number;
      refused: number;
      duplicates: number;
      sent: number;
      turned_down: number;
      unplaced: number;
      problems: number;
      sales: number;
    }[]
  >`
    SELECT ${key} AS key, ${name} AS name,
      COUNT(*)::int AS received,
      COUNT(*) FILTER (WHERE l.state <> 'REFUSED')::int AS accepted,
      COUNT(*) FILTER (WHERE l.state = 'REFUSED')::int AS refused,
      COUNT(*) FILTER (WHERE l.refusal = 'duplicate')::int AS duplicates,
      COUNT(*) FILTER (WHERE l.state = 'SENT')::int AS sent,
      COUNT(*) FILTER (WHERE l.state = 'REJECTED')::int AS turned_down,
      COUNT(*) FILTER (WHERE l.state = 'UNPLACED')::int AS unplaced,
      COUNT(*) FILTER (WHERE l.state IN ('FAILED', 'UNCLEAR'))::int AS problems,
      COUNT(*) FILTER (WHERE l.status IN (${salesList}))::int AS sales
    FROM leads l
    JOIN affiliates a ON a.id = l.affiliate_id
    JOIN offers eo ON eo.id = l.offer_id
    JOIN offers o ON o.id = COALESCE(l.target_offer_id, l.offer_id)
    JOIN advertisers ad ON ad.id = o.advertiser_id
    WHERE l.brand_id = ${args.brandId} AND l.created_at >= ${args.from} AND l.created_at < ${args.to}
      ${mine} ${offers}
    GROUP BY 1 ORDER BY received DESC, 2 LIMIT 500`;
  // Turned down (or not sendable) at one advertiser, then sent on: counted where it happened
  const movedKey =
    args.by === 'partner'
      ? Prisma.sql`l.affiliate_id`
      : args.by === 'offer'
        ? Prisma.sql`l.offer_id`
        : Prisma.sql`o.advertiser_id`;
  const moved = await db.$queryRaw<{ key: string; name: string | null; n: number }[]>`
    SELECT ${movedKey} AS key, ${name} AS name, COUNT(*)::int AS n
    FROM lead_routings r
    JOIN leads l ON l.id = r.lead_id
    JOIN affiliates a ON a.id = l.affiliate_id
    JOIN offers eo ON eo.id = l.offer_id
    JOIN offers o ON o.id = r.target_offer_id
    JOIN advertisers ad ON ad.id = o.advertiser_id
    WHERE r.outcome IN ('rejected', 'failed') AND l.brand_id = ${args.brandId}
      AND l.created_at >= ${args.from} AND l.created_at < ${args.to} ${mine} ${offers}
    GROUP BY 1`;
  const out = new Map<string, LeadReportRow>();
  for (const r of rows)
    out.set(r.key, {
      key: r.key,
      name: r.name ?? r.key,
      received: r.received,
      accepted: r.accepted,
      refused: r.refused,
      duplicates: r.duplicates,
      sent: r.sent,
      turnedDown: r.turned_down,
      movedOn: 0,
      unplaced: r.unplaced,
      problems: r.problems,
      sales: r.sales,
    });
  for (const m of moved) {
    const row = out.get(m.key);
    if (row) row.movedOn = m.n;
    else
      out.set(m.key, {
        key: m.key,
        name: m.name ?? m.key,
        received: 0,
        accepted: 0,
        refused: 0,
        duplicates: 0,
        sent: 0,
        turnedDown: 0,
        movedOn: m.n,
        unplaced: 0,
        problems: 0,
        sales: 0,
      });
  }
  return [...out.values()];
}
