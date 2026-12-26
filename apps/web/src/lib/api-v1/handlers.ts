/**
 * One function per route of the public API (API-1): asks the app's own handler (./forward) and puts
 * the answer into the contract's names. Nothing is decided here about who may see what.
 */
import { schemas } from '@fb/api-contract';
import { DIMENSIONS, NAMED_REPORTS, VISIBLE_MEASURES } from '@fb/shared/reports';
import { GET as adminPartner, PATCH as adminPartnerStatus } from '@/app/api/admin/affiliates/[id]/route';
import { GET as adminPartners } from '@/app/api/admin/affiliates/route';
import { GET as adminCommissions } from '@/app/api/admin/commissions/route';
import {
  POST as adminAddCode,
  PUT as adminChangeCode,
  GET as adminCodes,
} from '@/app/api/admin/coupons/route';
import { GET as adminEvents } from '@/app/api/admin/events/route';
import { GET as adminPayments } from '@/app/api/admin/payments/route';
import { GET as adminRows } from '@/app/api/admin/reports/drill/route';
import { GET as adminReportOptions } from '@/app/api/admin/reports/options/route';
import { GET as adminReport } from '@/app/api/admin/reports/route';
import { GET as adminTraders } from '@/app/api/admin/traders/route';
import { GET as ownBalance } from '@/app/api/affiliate/balance/route';
import { POST as ownAddCampaign, GET as ownCampaigns } from '@/app/api/affiliate/campaigns/route';
import { GET as ownCreatives } from '@/app/api/affiliate/creatives/route';
import { GET as ownLeadProducts } from '@/app/api/affiliate/lead-products/route';
import { GET as ownLead } from '@/app/api/affiliate/leads/[id]/route';
import { GET as ownLeads, POST as ownSendLead } from '@/app/api/affiliate/leads/route';
import { POST as ownAddLink, GET as ownLinks } from '@/app/api/affiliate/links/route';
import { GET as ownCodes } from '@/app/api/affiliate/promo-codes/route';
import { GET as ownRows } from '@/app/api/affiliate/reports/drill/route';
import { GET as ownReportOptions } from '@/app/api/affiliate/reports/options/route';
import { GET as ownReport } from '@/app/api/affiliate/reports/route';
import { GET as ownStatement } from '@/app/api/affiliate/statement/route';
import { GET as ownTraders } from '@/app/api/affiliate/traders/route';
import type { ApiCaller } from '@/lib/api-keys';
import { prisma } from '@/lib/prisma';
import type { Handlers } from './app';
import { ApiError, forward } from './forward';

// biome-ignore lint/suspicious/noExplicitAny: answers of the app's handlers; the contract checks what is made of them
type Any = any;

export const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
export const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const snakeKeys = <T>(o: Record<string, T>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [snake(k), v])) as Record<string, T>;
const camelList = (s: string | undefined) => s?.split(',').map(camel).join(',');
const iso = (v: string | null | undefined) => (v ? new Date(v).toISOString() : null);

// ─── Partners ────────────────────────────────────────────────────────

const partnerBase = (p: Any, stats: Any) => ({
  id: p.id,
  name: p.name,
  email: p.email,
  status: p.status,
  status_reason: p.statusReason ?? null,
  referral_code: p.referralCode,
  country: p.country ?? null,
  tags: p.tags,
  group: p.group ?? null,
  manager: p.manager ? { id: p.manager.id, name: p.manager.name } : null,
  approved_at: iso(p.approvedAt),
  last_sign_in_at: iso(p.lastLogin),
  payment_frequency: p.paymentFrequency,
  risk: { level: p.risk.level, score: p.risk.score },
  compliance: { state: p.compliance.state, payments_held: p.compliance.paymentsHeld },
  totals: {
    clicks: stats?.clicks ?? 0,
    signups: stats?.leads ?? 0,
    customers: stats?.customers ?? 0,
    net_sales_cents: stats?.revenueCents ?? 0,
    commission_cents: stats?.earningsCents ?? 0,
  },
});

const codeBase = (c: Any) => ({
  id: c.id,
  code: c.code,
  description: c.description ?? null,
  discount_type: c.discountType,
  discount_value: c.discountValue,
  currency: c.currency,
  max_uses: c.maxUses ?? null,
  is_active: c.isActive,
  starts_at: iso(c.startsAt),
  expires_at: iso(c.expiresAt),
});
const code = (c: Any) => ({
  ...codeBase(c),
  partner: c.affiliateId ? { id: c.affiliateId, referral_code: c.partnerCode ?? null } : null,
  platform_status: c.push,
  created_at: iso(c.createdAt) as string,
});

/** One code as the list shows it, after making or changing it (which needs no read scope). */
async function codeById(request: Request, caller: ApiCaller, id: string) {
  const { coupons } = await forward(request, caller, adminCodes, '/api/admin/coupons');
  const found = coupons.find((c: Any) => c.id === id);
  if (!found) throw new ApiError(404, 'not_found', 'Promo code not found');
  return code(found);
}

// ─── Reports ─────────────────────────────────────────────────────────

const PERIODS = [
  ['yesterday', 'Yesterday'],
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['90d', 'Last 90 days'],
  ['last_week', 'Last week, Monday to Sunday'],
  ['mtd', 'This month'],
  ['last_month', 'Last month'],
  ['ytd', 'This year'],
  ['12m', 'This month and the 11 before it'],
] as const;

/** The screens ignore what they do not know; a program should be told instead. */
function reportParams(q: Any) {
  if (q.period && (q.from || q.to))
    throw new ApiError(400, 'invalid_request', 'Give period, or from and to, not both');
  if (!!q.from !== !!q.to) throw new ApiError(400, 'invalid_request', 'Give from and to together');
  if (q.period && !PERIODS.some(([k]) => k === q.period))
    throw new ApiError(400, 'invalid_request', `period: choose ${PERIODS.map(([k]) => k).join(', ')}`);
  if (q.from) {
    const days = (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000;
    if (days < 0) throw new ApiError(400, 'invalid_request', 'from must not be after to');
    if (days > 400) throw new ApiError(400, 'invalid_request', 'At most 400 days at a time');
  }
  return {
    period: q.from ? 'custom' : camel(q.period ?? '30d'),
    from: q.from,
    to: q.to,
    campaign: q.campaign,
    s1: q.s1,
    country: q.country,
    product: q.product,
    affiliate: q.partner_id,
    manager: q.manager_id,
    group: q.group_id,
    tag: q.tag,
    page: q.page,
    pageSize: q.page_size,
  };
}

function reportAnswer(q: Any, r: Any) {
  // Dropped by the report engine: unknown, or hidden from this caller
  const missing = [
    ...(q.group_by?.split(',') ?? []).filter((g: string) => g && !r.groupBy.includes(g)),
    ...(q.measures?.split(',') ?? []).filter((m: string) => m && !r.measures.includes(camel(m))),
  ];
  if (missing.length)
    throw new ApiError(
      400,
      'invalid_request',
      `Not in your reports: ${missing.join(', ')}. See report-options`,
    );
  if (q.sort && r.sort.by !== camel(q.sort))
    throw new ApiError(400, 'invalid_request', 'sort: choose a measure or a dimension you asked for');
  const pick = (v: Record<string, number | null>) =>
    Object.fromEntries(r.measures.map((m: string) => [snake(m), v[m] ?? null]));
  return {
    period: { from: r.period.from, to: r.period.to },
    group_by: r.groupBy,
    measures: r.measures.map(snake),
    data: r.rows.map((row: Any) => ({ keys: row.keys, labels: row.labels, values: pick(row.values) })),
    totals: pick(r.totals),
    page: r.page,
    page_size: r.pageSize,
    total: r.total,
    as_of: iso(r.freshness?.asOf),
  };
}

const grouped = (q: Any) => ({
  ...reportParams(q),
  groupBy: q.group_by,
  measures: camelList(q.measures),
  sort: q.sort && camel(q.sort),
  dir: q.dir,
});

const rows = (d: Any) => ({
  period: { from: d.period.from, to: d.period.to },
  columns: d.columns.map((c: Any) => ({ key: snake(c.key), label: c.label, kind: c.kind })),
  data: d.rows.map((r: Any) =>
    snakeKeys(Object.fromEntries(d.columns.map((c: Any) => [c.key, r[c.key] ?? null]))),
  ),
  page: d.page,
  page_size: d.pageSize,
  total: d.total,
});

/** `r`: any report of this caller; it carries the formula KPIs they may add */
function reportOptions(o: Any, r: Any, partner: boolean) {
  const hidden = new Set<string>(o.hidden);
  return {
    dimensions: DIMENSIONS.filter((d) => !partner || d.partner).map((d) => ({ key: d.key, label: d.label })),
    measures: [
      ...VISIBLE_MEASURES.filter((m) => !partner || m.partner).map((m) => ({
        key: m.key as string,
        label: m.label,
        kind: m.kind as string,
        description: m.help,
      })),
      ...r.kpis.map((k: Any) => ({
        key: k.key as string,
        label: k.label as string,
        kind: String(k.kind).toLowerCase(),
        description: (k.help as string) ?? '',
      })),
    ]
      .filter((m) => !hidden.has(m.key))
      .map((m) => ({ ...m, key: snake(m.key) })),
    lists: schemas.LISTS.filter((l) => NAMED_REPORTS.some((r) => r.list === l && o.reports.includes(r.key))),
    periods: PERIODS.map(([key, label]) => ({ key, label })),
    products: o.products.map((p: Any) => ({ id: p.id, name: p.label })),
    campaigns: (o.campaigns ?? []).map((c: Any) => ({ id: c.id, name: c.label })),
  };
}

// ─── The routes ──────────────────────────────────────────────────────

const results = (r: Any) => ({
  clicks: r.clicks,
  signups: r.signups,
  customers: r.customers,
  commission_cents: r.commissionCents,
});

export const handlers: Handlers = {
  me: async ({ caller }) => ({
    audience: caller.audience === 'STAFF' ? 'staff' : 'partner',
    key: {
      id: caller.keyId,
      name: caller.keyName,
      scopes: caller.scopes,
      expires_at: caller.expiresAt?.toISOString() ?? null,
      calls_per_minute: caller.limit.max,
    },
    partner: caller.partner && { id: caller.partner.id, referral_code: caller.partner.referralCode },
  }),

  listPartners: async ({ request, caller, query: q }) => {
    const r = await forward(request, caller, adminPartners, '/api/admin/affiliates', {
      query: {
        q: q.q,
        status: q.status,
        manager: q.manager_id,
        group: q.group_id,
        tag: q.tag,
        country: q.country,
        joinedFrom: q.joined_from,
        joinedTo: q.joined_to,
        page: q.page,
        pageSize: q.page_size,
      },
    });
    return {
      data: r.rows.map((p: Any) => ({
        ...partnerBase(p, p.stats),
        company: p.company ?? null,
        joined_at: iso(p.joinedAt),
      })),
      page: r.page,
      page_size: r.pageSize,
      total: r.total,
    };
  },

  getPartner: async ({ request, caller, params }) => {
    const r = await forward(request, caller, adminPartner, `/api/admin/affiliates/${params.id}`, { params });
    const p = r.partner;
    return {
      ...partnerBase(p, r.stats),
      company: p.companyName ?? null,
      joined_at: iso(p.createdAt) as string,
      phone: p.phone ?? null,
      telegram: p.telegram ?? null,
      website: p.website ?? null,
      plan: r.plan ? { name: r.plan.name, headline: r.plan.headline } : null,
      next_statuses: p.statusMoves,
    };
  },

  setPartnerStatus: async ({ request, caller, params, body }) => {
    const r = await forward(request, caller, adminPartnerStatus, `/api/admin/affiliates/${params.id}`, {
      method: 'PATCH',
      params,
      body,
    });
    return { id: params.id, status: r.status };
  },

  listTraders: async ({ request, caller, query: q }) => {
    const r = await forward(request, caller, adminTraders, '/api/admin/traders', {
      query: {
        q: q.q,
        affiliateId: q.partner_id,
        attributed: q.attributed,
        customer: q.customer,
        country: q.country,
        from: q.from,
        to: q.to,
        page: q.page,
        pageSize: q.page_size,
      },
    });
    return {
      data: r.rows.map((t: Any) => ({
        id: t.id,
        platform: t.platform,
        external_id: t.externalId,
        country: t.country ?? null,
        promo_code: t.promoCode ?? null,
        campaign: t.click?.campaign ?? null,
        s1: t.click?.s1 ?? null,
        signed_up_at: iso(t.signedUpAt),
        first_purchase_at: iso(t.firstPurchaseAt),
        purchases: t.purchases,
        net_sales_cents: t.revenueCents - t.refundedCents,
        commission_cents: t.commissionCents,
        attributed_by: t.method ?? null,
        partner: t.partner && { id: t.partner.id, name: t.partner.name, referral_code: t.partner.code },
        refunds: t.refunds,
      })),
      page: r.page,
      page_size: r.pageSize,
      total: r.total,
    };
  },

  listCommissions: async ({ request, caller, query: q }) => {
    const r = await forward(request, caller, adminCommissions, '/api/admin/commissions', {
      query: { status: q.status, affiliateId: q.partner_id, q: q.q, cursor: q.cursor, limit: q.limit },
    });
    return {
      data: r.commissions.map((c: Any) => ({
        id: c.id,
        status: c.status,
        kind: c.kind ?? null,
        partner: { id: c.affiliateId, referral_code: c.affiliate.referralCode },
        amount_cents: c.amountCents,
        reversed_cents: c.reversedCents,
        net_cents: c.netCents,
        base_cents: c.baseCents ?? null,
        rate: c.rate ?? null,
        plan: c.planName,
        override_level: c.tierLevel,
        sub_affiliate: c.sub,
        trader_external_id: c.trader?.externalId ?? null,
        event: c.event && {
          type: c.event.type,
          external_id: c.event.externalId,
          occurred_at: iso(c.event.occurredAt),
        },
        reason: c.reason ?? null,
        created_at: iso(c.createdAt),
        matures_at: iso(c.maturesAt),
      })),
      next_cursor: r.nextCursor ?? null,
    };
  },

  listEvents: async ({ request, caller, query: q }) => {
    const r = await forward(request, caller, adminEvents, '/api/admin/events', { query: q });
    return {
      data: r.events.map((e: Any) => ({
        id: e.id,
        type: e.type,
        status: e.status,
        error: e.error ?? null,
        source: e.source,
        external_id: e.externalId,
        order_id: e.orderId ?? null,
        trader_external_id: e.traderExternalId ?? null,
        product_external_id: e.productExternalId ?? null,
        partner: e.affiliateId ? { id: e.affiliateId, referral_code: e.affiliate.referralCode } : null,
        amount_cents: e.amountCents ?? null,
        currency: e.currency ?? null,
        net_base_cents: e.netBaseCents ?? null,
        promo_code: e.coupon ?? null,
        first_purchase: !!e.isFirstPurchase,
        occurred_at: iso(e.occurredAt),
        received_at: iso(e.receivedAt),
      })),
      next_cursor: r.nextCursor,
    };
  },

  listPayments: async ({ request, caller, query: q }) => {
    const r = await forward(request, caller, adminPayments, '/api/admin/payments', {
      query: { status: q.status, affiliateId: q.partner_id, q: q.q, cursor: q.cursor, limit: q.limit },
    });
    return {
      data: r.payments.map((p: Any) => ({
        id: p.id,
        status: p.status,
        cycle: p.cycle?.label ?? null,
        commission_cents: p.commissionCents,
        adjustment_cents: p.adjustmentCents,
        amount_cents: p.amountBaseCents ?? null,
        fee_cents: p.feeCents ?? null,
        payout_currency: p.payoutCurrency ?? null,
        payout_amount_cents: p.amountPayoutCents ?? null,
        method: p.methodKey ?? null,
        reference: p.reference ?? null,
        created_at: iso(p.createdAt),
        paid_at: iso(p.paidAt),
        partner: { id: p.affiliate.id, name: p.affiliate.name, referral_code: p.affiliate.referralCode },
        hold_reason: p.holdReason ?? null,
        approved_at: iso(p.approvedAt),
      })),
      next_cursor: r.nextCursor ?? null,
    };
  },

  listPromoCodes: async ({ request, caller }) => {
    const r = await forward(request, caller, adminCodes, '/api/admin/coupons');
    return { data: r.coupons.map(code) };
  },

  createPromoCode: async ({ request, caller, body }) => {
    if (
      body.partner_id &&
      !(await prisma.affiliate.findUnique({ where: { id: body.partner_id }, select: { id: true } }))
    )
      throw new ApiError(404, 'not_found', 'Partner not found');
    if (await prisma.coupon.findUnique({ where: { code: body.code }, select: { id: true } }))
      throw new ApiError(409, 'conflict', 'There is already a promo code with that name');
    const r = await forward(request, caller, adminAddCode, '/api/admin/coupons', {
      method: 'POST',
      body: {
        code: body.code,
        description: body.description,
        discountType: body.discount_type,
        discountValue: body.discount_value,
        currency: body.currency,
        maxUses: body.max_uses,
        affiliateId: body.partner_id,
        startsAt: body.starts_at,
        expiresAt: body.expires_at,
      },
    });
    return codeById(request, caller, r.coupon.id);
  },

  changePromoCode: async ({ request, caller, params, body }) => {
    await codeById(request, caller, params.id);
    await forward(request, caller, adminChangeCode, '/api/admin/coupons', {
      method: 'PUT',
      body: {
        id: params.id,
        isActive: body.is_active,
        description: body.description,
        maxUses: body.max_uses,
        expiresAt: body.expires_at,
      },
    });
    return codeById(request, caller, params.id);
  },

  staffReport: async ({ request, caller, query: q }) =>
    reportAnswer(q, await forward(request, caller, adminReport, '/api/admin/reports', { query: grouped(q) })),

  staffReportOptions: async ({ request, caller }) =>
    reportOptions(
      await forward(request, caller, adminReportOptions, '/api/admin/reports/options'),
      await forward(request, caller, adminReport, '/api/admin/reports', { query: { pageSize: 1 } }),
      false,
    ),

  staffReportList: async ({ request, caller, params, query: q }) =>
    rows(
      await forward(request, caller, adminRows, '/api/admin/reports/drill', {
        query: { ...reportParams(q), list: params.list },
      }),
    ),

  getBalance: async ({ request, caller }) => {
    const { summary: b } = await forward(request, caller, ownBalance, '/api/affiliate/balance');
    return {
      currency: b.currency,
      balance_cents: b.balanceCents,
      pending_cents: b.pendingCents,
      ready_cents: b.readyCents,
      in_approval_cents: b.inApprovalCents,
      approved_cents: b.approvedCents,
      paid_cents: b.paidCents,
      payment_frequency: b.frequency,
      next_payment_date: iso(b.nextPaymentDate),
    };
  },

  listOwnPayments: async ({ request, caller }) => {
    const r = await forward(request, caller, ownBalance, '/api/affiliate/balance');
    return {
      data: r.payments.map((p: Any) => ({
        id: p.id,
        status: p.status,
        cycle: p.cycle ?? null,
        commission_cents: p.commissionCents,
        adjustment_cents: p.adjustmentCents,
        amount_cents: p.amountCents ?? null,
        fee_cents: p.feeCents ?? null,
        payout_currency: p.payoutCurrency ?? null,
        payout_amount_cents: p.amountPayoutCents ?? null,
        method: p.methodKey ?? null,
        reference: p.reference ?? null,
        created_at: iso(p.createdAt),
        paid_at: iso(p.paidAt),
      })),
    };
  },

  getStatement: async ({ request, caller, query }) => {
    const r = await forward(request, caller, ownStatement, '/api/affiliate/statement', { query });
    return {
      opening_cents: r.openingCents,
      closing_cents: r.closingCents,
      data: r.entries.map((e: Any) => ({
        at: iso(e.at),
        type: e.type,
        amount_cents: e.amountCents,
        balance_cents: e.balanceCents,
        order: e.order ?? null,
        cycle: e.cycle ?? null,
        reference: e.reference ?? null,
        note: e.note ?? null,
      })),
    };
  },

  listOwnCommissions: async ({ request, caller, query: q }) =>
    rows(
      await forward(request, caller, ownRows, '/api/affiliate/reports/drill', {
        query: { ...reportParams(q), list: 'commissions' },
        also: ['portal.reports.view'],
      }),
    ),

  listOwnTraders: async ({ request, caller, query }) => {
    const r = await forward(request, caller, ownTraders, '/api/affiliate/traders', { query });
    return {
      data: r.traders.map((t: Any) => ({
        id: t.id,
        platform: t.platform,
        external_id: t.externalId,
        country: t.country ?? null,
        promo_code: t.promoCode ?? null,
        campaign: t.campaign,
        s1: t.s1,
        signed_up_at: iso(t.signedUpAt),
        first_purchase_at: iso(t.firstPurchaseAt),
        purchases: t.purchases,
        net_sales_cents: t.netSalesCents,
        commission_cents: t.commissionCents,
        via: t.via,
        sales_in_review: t.inReview,
      })),
      page: r.page,
      page_size: r.pageSize,
      total: r.total,
    };
  },

  ownReport: async ({ request, caller, query: q }) =>
    reportAnswer(
      q,
      await forward(request, caller, ownReport, '/api/affiliate/reports', { query: grouped(q) }),
    ),

  ownReportOptions: async ({ request, caller }) =>
    reportOptions(
      await forward(request, caller, ownReportOptions, '/api/affiliate/reports/options'),
      await forward(request, caller, ownReport, '/api/affiliate/reports', { query: { pageSize: 1 } }),
      true,
    ),

  ownReportList: async ({ request, caller, params, query: q }) =>
    rows(
      await forward(request, caller, ownRows, '/api/affiliate/reports/drill', {
        query: { ...reportParams(q), list: params.list },
      }),
    ),

  getLinks: async ({ request, caller, query }) => {
    const r = await forward(request, caller, ownLinks, '/api/affiliate/links', { query });
    return {
      referral_code: r.referralCode,
      tracking_link: r.defaultLink,
      direct_link: r.directLink ?? null,
      short_links: r.shortLinks.map((l: Any) => ({
        id: l.id,
        code: l.code,
        url: l.url,
        name: l.name ?? null,
        campaign: l.campaign?.key ?? null,
        is_active: l.isActive,
        created_at: iso(l.createdAt),
        ...results(l),
      })),
      landing_pages: r.landingPages.map((p: Any) => ({
        id: p.id,
        name: p.name,
        url: p.url,
        language: p.language ?? null,
      })),
    };
  },

  createShortLink: async ({ request, caller, body }) => {
    const { landing_url, ...rest } = body;
    const r = await forward(request, caller, ownAddLink, '/api/affiliate/links', {
      method: 'POST',
      body: { ...rest, url: landing_url },
    });
    return { id: r.id, code: r.code, url: r.url };
  },

  listLeadProducts: async ({ request, caller }) => {
    const r = await forward(request, caller, ownLeadProducts, '/api/affiliate/lead-products');
    return { consent: r.consent, consent_max_age_hours: r.consentMaxAgeHours, data: r.products };
  },

  sendLead: async ({ request, caller, body }) => {
    const r = await forward(request, caller, ownSendLead, '/api/affiliate/leads', { method: 'POST', body });
    return { id: r.id, state: r.state, created_at: r.created_at, again: r.again };
  },

  listLeads: async ({ request, caller, query }) => {
    const r = await forward(request, caller, ownLeads, '/api/affiliate/leads', {
      query: { offer: query.offer_id, state: query.state, page: query.page },
    });
    return { total: r.total, page: r.page, data: r.leads };
  },

  getLead: async ({ request, caller, params }) =>
    forward(request, caller, ownLead, `/api/affiliate/leads/${encodeURIComponent(params.id)}`, {
      params: { id: params.id },
    }),

  listCampaigns: async ({ request, caller, query }) => {
    const r = await forward(request, caller, ownCampaigns, '/api/affiliate/campaigns', { query });
    return {
      from: r.range.from,
      to: r.range.to,
      data: r.campaigns.map((c: Any) => ({
        id: c.id,
        key: c.key,
        name: c.name ?? null,
        status: c.status,
        created_at: iso(c.createdAt),
        ...results(c),
      })),
    };
  },

  createCampaign: async ({ request, caller, body }) =>
    forward(request, caller, ownAddCampaign, '/api/affiliate/campaigns', { method: 'POST', body }),

  listOwnPromoCodes: async ({ request, caller }) => {
    const r = await forward(request, caller, ownCodes, '/api/affiliate/promo-codes');
    return {
      data: r.codes.map((c: Any) => ({
        ...codeBase(c),
        state: c.state,
        uses: c.uses,
        traders_won: c.tradersWon,
        net_sales_cents: c.netRevenueCents,
        commission_cents: c.commissionCents,
      })),
    };
  },

  listCreatives: async ({ request, caller }) => {
    const r = await forward(request, caller, ownCreatives, '/api/affiliate/creatives');
    return {
      data: r.creatives.map((c: Any) => ({
        id: c.id,
        name: c.name,
        kind: c.kind,
        description: c.description ?? null,
        file_url: c.fileUrl ?? null,
        external_url: c.externalUrl ?? null,
        width: c.width ?? null,
        height: c.height ?? null,
        language: c.language ?? null,
        countries: c.countries,
        tags: c.tags,
        subject: c.subject ?? null,
        body: c.body ?? null,
        link: c.link,
        published_at: iso(c.publishedAt),
      })),
    };
  },
};
