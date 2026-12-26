/**
 * What the public API takes and returns (API-1). Names are snake_case, money is whole cents in the
 * program's base currency unless a currency stands beside it, times are ISO 8601 in UTC.
 * Adding a field is fine; renaming or removing one needs a new version (/api/v2).
 */
import { z } from '@hono/zod-openapi';

export { z };

const id = z.string();
const cents = z.int();
const count = z.int();
const time = z.iso.datetime();
const nullableTime = time.nullable();

export const ErrorBody = z
  .object({
    error: z.string().openapi({
      description:
        'What went wrong, for code: invalid_request, unauthorized, forbidden, insufficient_scope, ip_not_allowed, agreement_required, not_found, conflict, refused, rate_limited, server_error',
      example: 'insufficient_scope',
    }),
    message: z.string().openapi({ description: 'The same, for people' }),
  })
  .openapi('Problem');

// ─── Shared filters ──────────────────────────────────────────────────

/** A list in a query string: `status=ACTIVE,PENDING` */
const list = (description: string) => z.string().max(500).optional().openapi({ description });
const day = (description: string) => z.iso.date().optional().openapi({ description, example: '2026-01-31' });
export const pageQuery = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  page_size: z.coerce.number().int().min(10).max(200).default(50),
};
export const cursorQuery = {
  cursor: z
    .string()
    .max(64)
    .optional()
    .openapi({ description: 'next_cursor from the page before; leave out for the first page' }),
  limit: z.coerce.number().int().min(1).max(200).default(50),
};
const nextCursor = z.string().nullable().openapi({ description: 'null on the last page' });
const paged = {
  page: count,
  page_size: count,
  total: count.openapi({ description: 'Matching rows on all pages' }),
};

export const IdParam = z.object({ id: z.string().min(1).max(40) });

// ─── The key ─────────────────────────────────────────────────────────

export const Me = z
  .object({
    audience: z.enum(['staff', 'partner']),
    key: z.object({
      id,
      name: z.string(),
      scopes: z.array(z.string()),
      expires_at: nullableTime,
      calls_per_minute: count,
    }),
    partner: z
      .object({ id, referral_code: z.string() })
      .nullable()
      .openapi({ description: 'The partner account; null for staff keys' }),
  })
  .openapi('Me');

// ─── Partners ────────────────────────────────────────────────────────

const named = z.object({ id, name: z.string() });
export const PARTNER_STATUS = ['PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED', 'TERMINATED'] as const;

const partnerFields = {
  id,
  name: z.string(),
  email: z.string(),
  status: z.string().openapi({ example: 'ACTIVE' }),
  status_reason: z.string().nullable(),
  referral_code: z.string(),
  company: z.string().nullable(),
  country: z.string().nullable().openapi({ description: 'Two-letter code', example: 'AE' }),
  tags: z.array(z.string()),
  group: named.nullable(),
  manager: named.nullable(),
  joined_at: time,
  approved_at: nullableTime,
  last_sign_in_at: nullableTime,
  payment_frequency: z.string().openapi({ example: 'MONTHLY' }),
  risk: z.object({ level: z.string(), score: count }),
  compliance: z.object({ state: z.string(), payments_held: z.boolean() }),
  totals: z
    .object({
      clicks: count,
      signups: count,
      customers: count,
      net_sales_cents: cents,
      commission_cents: cents,
    })
    .openapi({ description: 'Since the partner joined' }),
};
export const Partner = z.object(partnerFields).openapi('Partner');
export const PartnerDetail = z
  .object({
    ...partnerFields,
    phone: z.string().nullable(),
    telegram: z.string().nullable(),
    website: z.string().nullable(),
    plan: z.object({ name: z.string(), headline: z.string() }).nullable(),
    next_statuses: z.array(z.string()).openapi({ description: 'Where the status can move from here' }),
  })
  .openapi('PartnerDetail');
export const PartnersQuery = z.strictObject({
  q: z.string().trim().max(100).optional().openapi({ description: 'Name, email, company or referral code' }),
  status: list(`Any of ${PARTNER_STATUS.join(', ')}, separated by commas`),
  manager_id: z.string().max(40).optional().openapi({ description: 'A staff ID, or none' }),
  group_id: z.string().max(40).optional().openapi({ description: 'A partner group ID, or none' }),
  tag: z.string().trim().max(32).optional(),
  country: z.string().length(2).optional(),
  joined_from: day('Joined on or after this day'),
  joined_to: day('Joined on or before this day'),
  ...pageQuery,
});
export const PartnerList = z.object({ data: z.array(Partner), ...paged }).openapi('PartnerList');
export const PartnerStatusInput = z
  .strictObject({
    status: z.enum(PARTNER_STATUS),
    reason: z.string().trim().max(500).optional().openapi({
      description: 'Needed to suspend, reject or terminate; the partner sees it',
    }),
  })
  .openapi('PartnerStatusInput');
export const PartnerStatusResult = z.object({ id, status: z.string() }).openapi('PartnerStatusResult');

// ─── Traders ─────────────────────────────────────────────────────────

const traderFields = {
  id,
  platform: z.string().openapi({ example: 'match-trader' }),
  external_id: z.string().openapi({ description: "The trader's ID on the platform" }),
  country: z.string().nullable(),
  promo_code: z.string().nullable(),
  campaign: z.string().nullable(),
  s1: z.string().nullable(),
  signed_up_at: nullableTime,
  first_purchase_at: nullableTime,
  purchases: count,
  net_sales_cents: cents.openapi({ description: 'Sales less refunds and chargebacks' }),
  commission_cents: cents,
};
export const Trader = z
  .object({
    ...traderFields,
    attributed_by: z.string().nullable().openapi({ example: 'COOKIE' }),
    partner: z.object({ id, name: z.string(), referral_code: z.string() }).nullable(),
    refunds: count,
  })
  .openapi('Trader');
export const TradersQuery = z.strictObject({
  q: z.string().trim().max(200).optional().openapi({ description: "The trader's platform ID" }),
  partner_id: z.string().max(40).optional(),
  attributed: z.enum(['yes', 'none']).optional().openapi({ description: 'none: no partner has them' }),
  customer: z.enum(['yes', 'no']).optional().openapi({ description: 'Has bought' }),
  country: z.string().length(2).optional(),
  from: day('First seen on or after this day'),
  to: day('First seen on or before this day'),
  ...pageQuery,
});
export const TraderList = z.object({ data: z.array(Trader), ...paged }).openapi('TraderList');
export const OwnTrader = z
  .object({
    ...traderFields,
    via: z.enum(['link', 'promo', 'other']),
    sales_in_review: count.openapi({ description: 'Sales being checked; they earn once approved' }),
  })
  .openapi('OwnTrader');
export const OwnTradersQuery = z.strictObject({
  q: z.string().trim().max(100).optional().openapi({ description: "Part of the trader's platform ID" }),
  buyers: z.enum(['1']).optional().openapi({ description: '1: only those who bought' }),
  page: pageQuery.page,
});
export const OwnTraderList = z.object({ data: z.array(OwnTrader), ...paged }).openapi('OwnTraderList');

// ─── Commissions ─────────────────────────────────────────────────────

export const COMMISSION_STATUS = [
  'PENDING',
  'READY',
  'IN_APPROVAL',
  'APPROVED',
  'PAID',
  'REJECTED',
  'REVERSED',
] as const;
export const Commission = z
  .object({
    id,
    status: z.string().openapi({ example: 'PENDING' }),
    kind: z.string().nullable().openapi({ example: 'CPA' }),
    partner: z.object({ id, referral_code: z.string() }),
    amount_cents: cents,
    reversed_cents: cents,
    net_cents: cents,
    base_cents: cents.nullable().openapi({ description: 'What the rate was applied to' }),
    rate: z.number().nullable(),
    plan: z.string().nullable(),
    override_level: count.openapi({
      description: "0, or the level of an override on a sub-affiliate's commission",
    }),
    sub_affiliate: z.string().nullable(),
    trader_external_id: z.string().nullable(),
    event: z.object({ type: z.string(), external_id: z.string(), occurred_at: time }).nullable(),
    reason: z.string().nullable(),
    created_at: time,
    matures_at: nullableTime.openapi({ description: 'When the hold period ends' }),
  })
  .openapi('Commission');
export const CommissionsQuery = z.strictObject({
  status: z.enum(COMMISSION_STATUS).optional(),
  partner_id: z.string().max(40).optional(),
  q: z
    .string()
    .trim()
    .max(128)
    .optional()
    .openapi({ description: 'Referral code, trader ID or event ID, or part of one' }),
  ...cursorQuery,
});
export const CommissionList = z
  .object({ data: z.array(Commission), next_cursor: nextCursor })
  .openapi('CommissionList');

// ─── Payments ────────────────────────────────────────────────────────

export const PAYMENT_STATUS = [
  'IN_APPROVAL',
  'ON_HOLD',
  'APPROVED',
  'PAID',
  'FAILED',
  'CARRIED',
  'CANCELLED',
] as const;
const paymentFields = {
  id,
  status: z.string().openapi({ example: 'PAID' }),
  cycle: z.string().nullable().openapi({ example: 'January 2026' }),
  commission_cents: cents,
  adjustment_cents: cents,
  amount_cents: cents.nullable().openapi({ description: 'What is paid, in the base currency' }),
  fee_cents: cents.nullable(),
  payout_currency: z.string().nullable(),
  payout_amount_cents: cents
    .nullable()
    .openapi({ description: 'In payout_currency; null when the payment is split over several' }),
  method: z.string().nullable(),
  reference: z.string().nullable(),
  created_at: time,
  paid_at: nullableTime,
};
export const Payment = z
  .object({
    ...paymentFields,
    partner: z.object({ id, name: z.string(), referral_code: z.string() }),
    hold_reason: z.string().nullable(),
    approved_at: nullableTime,
  })
  .openapi('Payment');
export const PaymentsQuery = z.strictObject({
  status: z.enum(PAYMENT_STATUS).optional(),
  partner_id: z.string().max(40).optional(),
  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .openapi({ description: 'Name, email, referral code or payment reference, or part of one' }),
  ...cursorQuery,
});
export const PaymentList = z
  .object({ data: z.array(Payment), next_cursor: nextCursor })
  .openapi('PaymentList');
export const OwnPayment = z.object(paymentFields).openapi('OwnPayment');
export const OwnPaymentList = z
  .object({ data: z.array(OwnPayment).openapi({ description: 'The latest 50' }) })
  .openapi('OwnPaymentList');
export const Balance = z
  .object({
    currency: z.string(),
    balance_cents: cents.openapi({ description: 'Approved and not paid yet; below 0 after a clawback' }),
    pending_cents: cents.openapi({ description: 'Earned, still in the hold period' }),
    ready_cents: cents.openapi({ description: 'Hold over, waiting for the next payment cycle' }),
    in_approval_cents: cents,
    approved_cents: cents.openapi({ description: 'Approved and about to be sent' }),
    paid_cents: cents.openapi({ description: 'Paid so far' }),
    payment_frequency: z.string(),
    next_payment_date: nullableTime,
  })
  .openapi('Balance');
export const StatementQuery = z.strictObject({
  from: day('From this day'),
  to: day('Up to, not including, this day'),
});
export const Statement = z
  .object({
    opening_cents: cents,
    closing_cents: cents,
    data: z.array(
      z.object({
        at: time,
        type: z.string(),
        amount_cents: cents,
        balance_cents: cents.openapi({ description: 'After this entry' }),
        order: z.string().nullable(),
        cycle: z.string().nullable(),
        reference: z.string().nullable(),
        note: z.string().nullable(),
      }),
    ),
  })
  .openapi('Statement');

// ─── Platform events ─────────────────────────────────────────────────

export const EVENT_STATUS = ['RECEIVED', 'PROCESSED', 'UNATTRIBUTED', 'IGNORED', 'FAILED'] as const;
export const PlatformEvent = z
  .object({
    id,
    type: z.string().openapi({ example: 'PURCHASE' }),
    status: z.string(),
    error: z.string().nullable(),
    source: z.string(),
    external_id: z.string(),
    order_id: z.string().nullable(),
    trader_external_id: z.string().nullable(),
    product_external_id: z.string().nullable(),
    partner: z.object({ id, referral_code: z.string() }).nullable(),
    amount_cents: cents.nullable().openapi({ description: 'In currency' }),
    currency: z.string().nullable(),
    net_base_cents: cents.nullable().openapi({ description: 'Net, in the base currency' }),
    promo_code: z.string().nullable(),
    first_purchase: z.boolean(),
    occurred_at: time,
    received_at: time,
  })
  .openapi('PlatformEvent');
export const EventsQuery = z.strictObject({
  status: z.enum(EVENT_STATUS).optional(),
  type: z.string().max(40).optional().openapi({ example: 'PURCHASE' }),
  q: z.string().trim().max(128).optional().openapi({ description: 'A whole trader, order or event ID' }),
  ...cursorQuery,
});
export const EventList = z
  .object({ data: z.array(PlatformEvent), next_cursor: nextCursor })
  .openapi('EventList');

// ─── Promo codes ─────────────────────────────────────────────────────

const codeFields = {
  id,
  code: z.string(),
  description: z.string().nullable(),
  discount_type: z.string().openapi({ description: 'PERCENTAGE or FIXED' }),
  discount_value: z
    .number()
    .openapi({ description: 'In percent, or an amount in currency units (20 is $20, not cents)' }),
  currency: z.string(),
  max_uses: count.nullable(),
  is_active: z.boolean(),
  starts_at: nullableTime,
  expires_at: nullableTime,
};
export const PromoCode = z
  .object({
    ...codeFields,
    partner: z
      .object({ id, referral_code: z.string().nullable() })
      .nullable()
      .openapi({ description: 'Who earns on it; null: a code of the whole program' }),
    platform_status: z.string().openapi({
      description: 'On the trading platform: pushed, waiting, failed or not_pushed',
    }),
    created_at: time,
  })
  .openapi('PromoCode');
export const PromoCodeList = z.object({ data: z.array(PromoCode) }).openapi('PromoCodeList');
export const PromoCodeInput = z
  .strictObject({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9_-]{1,39}$/, 'Use 2 to 40 letters, digits, - and _'),
    description: z.string().trim().max(300).optional(),
    discount_type: z.enum(['PERCENTAGE', 'FIXED']).default('PERCENTAGE'),
    discount_value: z.number().positive().max(100_000),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .default('USD'),
    max_uses: z.int().min(1).max(10_000_000).optional(),
    partner_id: z.string().max(40).optional(),
    starts_at: time.optional(),
    expires_at: time.optional(),
  })
  .refine((v) => v.discount_type !== 'PERCENTAGE' || v.discount_value <= 100, {
    message: 'A percentage is at most 100',
    path: ['discount_value'],
  })
  .refine((v) => !v.starts_at || !v.expires_at || Date.parse(v.starts_at) < Date.parse(v.expires_at), {
    message: 'expires_at must be after starts_at',
    path: ['expires_at'],
  })
  .openapi('PromoCodeInput');
export const PromoCodeChange = z
  .strictObject({
    is_active: z.boolean().optional(),
    description: z.string().trim().max(300).optional(),
    max_uses: z.int().min(1).max(10_000_000).nullable().optional(),
    expires_at: time.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change')
  .openapi('PromoCodeChange');
export const OwnPromoCode = z
  .object({
    ...codeFields,
    state: z.string().openapi({ description: 'ACTIVE, PAUSED, SCHEDULED, EXPIRED or USED_UP' }),
    uses: count,
    traders_won: count,
    net_sales_cents: cents,
    commission_cents: cents,
  })
  .openapi('OwnPromoCode');
export const OwnPromoCodeList = z.object({ data: z.array(OwnPromoCode) }).openapi('OwnPromoCodeList');

// ─── Links, campaigns, creatives ─────────────────────────────────────

const results = { clicks: count, signups: count, customers: count, commission_cents: cents };
export const PeriodQuery = z.strictObject({
  from: day('From this day; 30 days back when left out'),
  to: day('Up to and including this day; today when left out'),
});
const campaignKey = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Use letters, digits, - and _ (up to 64)');
export const ShortLink = z
  .object({
    id,
    code: z.string(),
    url: z.string(),
    name: z.string().nullable(),
    campaign: z.string().nullable(),
    is_active: z.boolean(),
    created_at: time,
    ...results,
  })
  .openapi('ShortLink');
export const Links = z
  .object({
    referral_code: z.string(),
    tracking_link: z.string().openapi({ description: 'Add c=campaign and s1 to s5 for your own sub-IDs' }),
    direct_link: z.string().nullable(),
    short_links: z.array(ShortLink),
    landing_pages: z.array(
      z.object({ id, name: z.string(), url: z.string(), language: z.string().nullable() }),
    ),
  })
  .openapi('Links');
const sub = z.string().trim().max(255).optional();
export const ShortLinkInput = z
  .strictObject({
    name: z.string().trim().max(80).optional(),
    campaign: campaignKey.optional(),
    landing_url: z.url().max(2048).optional().openapi({ description: "A page on the program's website" }),
    s1: sub,
    s2: sub,
    s3: sub,
    s4: sub,
    s5: sub,
  })
  .openapi('ShortLinkInput');
export const ShortLinkCreated = z
  .object({ id, code: z.string(), url: z.string() })
  .openapi('ShortLinkCreated');
export const Campaign = z
  .object({
    id,
    key: z.string(),
    name: z.string().nullable(),
    status: z.string(),
    created_at: time,
    ...results,
  })
  .openapi('Campaign');
export const CampaignList = z
  .object({ from: z.string(), to: z.string(), data: z.array(Campaign) })
  .openapi('CampaignList');
export const CampaignInput = z
  .strictObject({ key: campaignKey, name: z.string().trim().max(120).optional() })
  .openapi('CampaignInput');
export const CampaignCreated = z.object({ id, key: z.string() }).openapi('CampaignCreated');
export const Creative = z
  .object({
    id,
    name: z.string(),
    kind: z.string().openapi({ example: 'BANNER' }),
    description: z.string().nullable(),
    file_url: z.string().nullable(),
    external_url: z.string().nullable(),
    width: count.nullable(),
    height: count.nullable(),
    language: z.string().nullable(),
    countries: z.array(z.string()),
    tags: z.array(z.string()),
    subject: z.string().nullable(),
    body: z.string().nullable(),
    link: z.string().openapi({ description: 'Your link for this creative, so its results are counted' }),
    published_at: nullableTime,
  })
  .openapi('Creative');
export const CreativeList = z.object({ data: z.array(Creative) }).openapi('CreativeList');

// ─── Reports ─────────────────────────────────────────────────────────

const reportFilters = {
  from: day('First day. Give from and to together, or period'),
  to: day('Last day'),
  period: z
    .string()
    .max(20)
    .optional()
    .openapi({ description: 'A named period instead of from and to; see report-options', example: '30d' }),
  campaign: z.string().max(40).optional().openapi({ description: 'A campaign ID, or ~ for none' }),
  s1: z.string().max(255).optional(),
  country: z.string().max(2).optional(),
  product: z.string().max(40).optional().openapi({ description: 'A product ID' }),
};
const staffFilters = {
  partner_id: list('One or more partner IDs, separated by commas'),
  manager_id: z.string().max(40).optional(),
  group_id: z.string().max(40).optional(),
  tag: z.string().max(32).optional(),
};
const rowPaging = { page: pageQuery.page, page_size: z.coerce.number().int().min(1).max(500).default(50) };
const reportShape = {
  group_by: list('One or two dimensions from report-options, separated by commas; day when left out'),
  measures: list('Measures from report-options, separated by commas'),
  sort: z.string().max(40).optional().openapi({ description: 'A measure, or a dimension in group_by' }),
  dir: z.enum(['asc', 'desc']).optional(),
  ...rowPaging,
};
export const StaffReportQuery = z.strictObject({ ...reportShape, ...reportFilters, ...staffFilters });
export const OwnReportQuery = z.strictObject({ ...reportShape, ...reportFilters });
const values = z.record(z.string(), z.number().nullable()).openapi({
  description: 'By measure. Money is in cents; rates run from 0 to 1',
  example: { clicks: 120, net_revenue_cents: 99_000 },
});
const reportPeriod = z.object({
  from: z.string(),
  to: z.string().openapi({ description: 'The day after the last day counted' }),
});
export const Report = z
  .object({
    period: reportPeriod,
    group_by: z.array(z.string()),
    measures: z.array(z.string()),
    data: z.array(
      z.object({
        keys: z.record(z.string(), z.string()).openapi({ example: { campaign: 'cmp_1' } }),
        labels: z.record(z.string(), z.string()).openapi({ example: { campaign: 'YouTube May' } }),
        values,
      }),
    ),
    totals: values,
    ...paged,
    as_of: nullableTime.openapi({ description: 'Reports count what arrived before this time' }),
  })
  .openapi('Report');
export const ReportOptions = z
  .object({
    dimensions: z.array(z.object({ key: z.string(), label: z.string() })),
    measures: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        kind: z.string().openapi({ description: 'count, money (cents), rate (0 to 1) or number' }),
        description: z.string(),
      }),
    ),
    lists: z.array(z.string()).openapi({ description: 'The lists this key can open at report-lists/{list}' }),
    periods: z.array(z.object({ key: z.string(), label: z.string() })),
    products: z.array(named),
    campaigns: z.array(named).openapi({ description: 'Partner keys: your campaigns' }),
  })
  .openapi('ReportOptions');
export const LISTS = ['clicks', 'signups', 'transactions', 'commissions', 'payments'] as const;
export const ListParam = z.object({ list: z.enum(LISTS) });
export const StaffListQuery = z.strictObject({ ...reportFilters, ...staffFilters, ...rowPaging });
export const OwnListQuery = z.strictObject({ ...reportFilters, ...rowPaging });
export const ReportListResult = z
  .object({
    period: reportPeriod,
    columns: z.array(z.object({ key: z.string(), label: z.string(), kind: z.string() })),
    data: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
    ...paged,
  })
  .openapi('ReportList');

// ─── Leads (LEAD-1) ──────────────────────────────────────────────────

export const LeadProduct = z
  .object({
    id: z.string().openapi({ description: 'The offer: send it as offer_id' }),
    name: z.string(),
    countries: z
      .array(z.string())
      .openapi({ description: 'Countries it takes leads from; empty: every country' }),
    fields: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        type: z.string().openapi({ description: 'text, email, phone, country, select, number or date' }),
        required: z.boolean(),
        options: z.array(z.string()).optional(),
      }),
    ),
    duplicate: z.object({
      match: z.string().openapi({ description: 'off, email, phone, either or both' }),
      days: z.number(),
    }),
    partner_daily_cap: z.number().nullable(),
    partner_monthly_cap: z.number().nullable(),
  })
  .openapi('LeadProduct');
export const LeadProductList = z
  .object({
    consent: z
      .object({ version: z.number(), text: z.string() })
      .nullable()
      .openapi({ description: 'Show this wording to the visitor; send its version with each lead' }),
    consent_max_age_hours: z.number(),
    data: z.array(LeadProduct),
  })
  .openapi('LeadProductList');
export const LeadInput = z
  .strictObject({
    offer_id: z.string().min(1).max(60),
    partner_lead_id: z.string().trim().min(1).max(100).optional().openapi({
      description: 'Your own ID: sending it again gives back the same lead instead of a new one',
    }),
    fields: z.record(z.string(), z.union([z.string(), z.number()])).openapi({
      description: 'The product’s fields by key; phone with + and the country code, country as ISO code',
    }),
    consent: z
      .strictObject({
        given: z.literal(true),
        at: z.string().max(40).openapi({ description: 'When the visitor agreed (ISO time)' }),
        version: z.number().int().openapi({ description: 'The consent wording’s version' }),
      })
      .openapi({ description: 'The visitor agreed to the wording of that version' }),
    language: z.string().trim().max(8).optional(),
    sub1: sub,
    sub2: sub,
    sub3: sub,
    sub4: sub,
    sub5: sub,
  })
  .openapi('LeadInput');
export const LeadTaken = z
  .object({
    id,
    state: z.string().openapi({ description: 'QUEUED (to be sent to the advertiser) or WAITING (kept)' }),
    created_at: time,
    again: z
      .boolean()
      .openapi({ description: 'True when this partner_lead_id was sent before: the same lead' }),
  })
  .openapi('LeadTaken');
export const Lead = z
  .object({
    id,
    partner_lead_id: z.string().nullable(),
    created_at: time,
    offer_id: z.string(),
    offer: z.string().nullable(),
    state: z.string().openapi({
      description:
        'REFUSED, WAITING, QUEUED, SENDING, SENT, REJECTED (by the advertiser), FAILED, UNCLEAR (being checked) or UNPLACED (no advertiser took it)',
    }),
    refusal: z.string().nullable(),
    refusal_note: z.string().nullable(),
    country: z.string().nullable(),
    email: z.string().openapi({ description: 'Masked' }),
    phone: z.string().openapi({ description: 'Masked' }),
    status: z
      .string()
      .nullable()
      .openapi({ description: 'The advertiser’s status, as a key of the program’s list' }),
    status_label: z.string().nullable(),
    status_at: time.nullable(),
  })
  .openapi('Lead');
export const LeadsQuery = z.strictObject({
  offer_id: z.string().max(60).optional(),
  state: z.string().max(20).optional(),
  page: z.coerce.number().int().min(0).max(10_000).optional(),
});
export const LeadList = z
  .object({ total: z.number(), page: z.number(), data: z.array(Lead) })
  .openapi('LeadList');
