// Made from the OpenAPI document by `pnpm --filter @fb/api-contract generate:sdk`. Do not change by hand.

export interface Me {
  audience: "staff" | "partner";
  key: {
    id: string;
    name: string;
    scopes: string[];
    expires_at: string | null;
    calls_per_minute: number;
  };
  /** The partner account; null for staff keys */
  partner: {
    id: string;
    referral_code: string;
  } | null;
}

export interface Problem {
  /** What went wrong, for code: invalid_request, unauthorized, forbidden, insufficient_scope, ip_not_allowed, agreement_required, not_found, conflict, refused, rate_limited, server_error */
  error: string;
  /** The same, for people */
  message: string;
}

export interface PartnerList {
  data: Partner[];
  page: number;
  page_size: number;
  /** Matching rows on all pages */
  total: number;
}

export interface Partner {
  id: string;
  name: string;
  email: string;
  status: string;
  status_reason: string | null;
  referral_code: string;
  company: string | null;
  /** Two-letter code */
  country: string | null;
  tags: string[];
  group: {
    id: string;
    name: string;
  } | null;
  manager: {
    id: string;
    name: string;
  } | null;
  joined_at: string;
  approved_at: string | null;
  last_sign_in_at: string | null;
  payment_frequency: string;
  risk: {
    level: string;
    score: number;
  };
  compliance: {
    state: string;
    payments_held: boolean;
  };
  /** Since the partner joined */
  totals: {
    clicks: number;
    signups: number;
    customers: number;
    net_sales_cents: number;
    commission_cents: number;
  };
}

export interface PartnerDetail {
  id: string;
  name: string;
  email: string;
  status: string;
  status_reason: string | null;
  referral_code: string;
  company: string | null;
  /** Two-letter code */
  country: string | null;
  tags: string[];
  group: {
    id: string;
    name: string;
  } | null;
  manager: {
    id: string;
    name: string;
  } | null;
  joined_at: string;
  approved_at: string | null;
  last_sign_in_at: string | null;
  payment_frequency: string;
  risk: {
    level: string;
    score: number;
  };
  compliance: {
    state: string;
    payments_held: boolean;
  };
  /** Since the partner joined */
  totals: {
    clicks: number;
    signups: number;
    customers: number;
    net_sales_cents: number;
    commission_cents: number;
  };
  phone: string | null;
  telegram: string | null;
  website: string | null;
  plan: {
    name: string;
    headline: string;
  } | null;
  /** Where the status can move from here */
  next_statuses: string[];
}

export interface PartnerStatusResult {
  id: string;
  status: string;
}

export interface PartnerStatusInput {
  status: "PENDING" | "ACTIVE" | "SUSPENDED" | "REJECTED" | "TERMINATED";
  /** Needed to suspend, reject or terminate; the partner sees it */
  reason?: string;
}

export interface TraderList {
  data: Trader[];
  page: number;
  page_size: number;
  /** Matching rows on all pages */
  total: number;
}

export interface Trader {
  id: string;
  platform: string;
  /** The trader's ID on the platform */
  external_id: string;
  country: string | null;
  promo_code: string | null;
  campaign: string | null;
  s1: string | null;
  signed_up_at: string | null;
  first_purchase_at: string | null;
  purchases: number;
  /** Sales less refunds and chargebacks */
  net_sales_cents: number;
  commission_cents: number;
  attributed_by: string | null;
  partner: {
    id: string;
    name: string;
    referral_code: string;
  } | null;
  refunds: number;
}

export interface CommissionList {
  data: Commission[];
  /** null on the last page */
  next_cursor: string | null;
}

export interface Commission {
  id: string;
  status: string;
  kind: string | null;
  partner: {
    id: string;
    referral_code: string;
  };
  amount_cents: number;
  reversed_cents: number;
  net_cents: number;
  /** What the rate was applied to */
  base_cents: number | null;
  rate: number | null;
  plan: string | null;
  /** 0, or the level of an override on a sub-affiliate's commission */
  override_level: number;
  sub_affiliate: string | null;
  trader_external_id: string | null;
  event: {
    type: string;
    external_id: string;
    occurred_at: string;
  } | null;
  reason: string | null;
  created_at: string;
  /** When the hold period ends */
  matures_at: string | null;
}

export interface EventList {
  data: PlatformEvent[];
  /** null on the last page */
  next_cursor: string | null;
}

export interface PlatformEvent {
  id: string;
  type: string;
  status: string;
  error: string | null;
  source: string;
  external_id: string;
  order_id: string | null;
  trader_external_id: string | null;
  product_external_id: string | null;
  partner: {
    id: string;
    referral_code: string;
  } | null;
  /** In currency */
  amount_cents: number | null;
  currency: string | null;
  /** Net, in the base currency */
  net_base_cents: number | null;
  promo_code: string | null;
  first_purchase: boolean;
  occurred_at: string;
  received_at: string;
}

export interface PaymentList {
  data: Payment[];
  /** null on the last page */
  next_cursor: string | null;
}

export interface Payment {
  id: string;
  status: string;
  cycle: string | null;
  commission_cents: number;
  adjustment_cents: number;
  /** What is paid, in the base currency */
  amount_cents: number | null;
  fee_cents: number | null;
  payout_currency: string | null;
  /** In payout_currency; null when the payment is split over several */
  payout_amount_cents: number | null;
  method: string | null;
  reference: string | null;
  created_at: string;
  paid_at: string | null;
  partner: {
    id: string;
    name: string;
    referral_code: string;
  };
  hold_reason: string | null;
  approved_at: string | null;
}

export interface PromoCodeList {
  data: PromoCode[];
}

export interface PromoCode {
  id: string;
  code: string;
  description: string | null;
  /** PERCENTAGE or FIXED */
  discount_type: string;
  /** In percent, or an amount in currency units (20 is $20, not cents) */
  discount_value: number;
  currency: string;
  max_uses: number | null;
  is_active: boolean;
  starts_at: string | null;
  expires_at: string | null;
  /** Who earns on it; null: a code of the whole program */
  partner: {
    id: string;
    referral_code: string | null;
  } | null;
  /** On the trading platform: pushed, waiting, failed or not_pushed */
  platform_status: string;
  created_at: string;
}

export interface PromoCodeInput {
  code: string;
  description?: string;
  discount_type?: "PERCENTAGE" | "FIXED";
  discount_value: number;
  currency?: string;
  max_uses?: number;
  partner_id?: string;
  starts_at?: string;
  expires_at?: string;
}

export interface PromoCodeChange {
  is_active?: boolean;
  description?: string;
  max_uses?: number | null;
  expires_at?: string | null;
}

export interface Report {
  period: {
    from: string;
    /** The day after the last day counted */
    to: string;
  };
  group_by: string[];
  measures: string[];
  data: ({
    keys: Record<string, string>;
    labels: Record<string, string>;
    /** By measure. Money is in cents; rates run from 0 to 1 */
    values: Record<string, number | null>;
  })[];
  /** By measure. Money is in cents; rates run from 0 to 1 */
  totals: Record<string, number | null>;
  page: number;
  page_size: number;
  /** Matching rows on all pages */
  total: number;
  /** Reports count what arrived before this time */
  as_of: string | null;
}

export interface ReportOptions {
  dimensions: {
    key: string;
    label: string;
  }[];
  measures: {
    key: string;
    label: string;
    /** count, money (cents), rate (0 to 1) or number */
    kind: string;
    description: string;
  }[];
  /** The lists this key can open at report-lists/{list} */
  lists: string[];
  periods: {
    key: string;
    label: string;
  }[];
  products: {
    id: string;
    name: string;
  }[];
  /** Partner keys: your campaigns */
  campaigns: {
    id: string;
    name: string;
  }[];
}

export interface ReportList {
  period: {
    from: string;
    /** The day after the last day counted */
    to: string;
  };
  columns: {
    key: string;
    label: string;
    kind: string;
  }[];
  data: (Record<string, string | number | boolean | null>)[];
  page: number;
  page_size: number;
  /** Matching rows on all pages */
  total: number;
}

export interface Balance {
  currency: string;
  /** Approved and not paid yet; below 0 after a clawback */
  balance_cents: number;
  /** Earned, still in the hold period */
  pending_cents: number;
  /** Hold over, waiting for the next payment cycle */
  ready_cents: number;
  in_approval_cents: number;
  /** Approved and about to be sent */
  approved_cents: number;
  /** Paid so far */
  paid_cents: number;
  payment_frequency: string;
  next_payment_date: string | null;
}

export interface OwnPaymentList {
  /** The latest 50 */
  data: OwnPayment[];
}

export interface OwnPayment {
  id: string;
  status: string;
  cycle: string | null;
  commission_cents: number;
  adjustment_cents: number;
  /** What is paid, in the base currency */
  amount_cents: number | null;
  fee_cents: number | null;
  payout_currency: string | null;
  /** In payout_currency; null when the payment is split over several */
  payout_amount_cents: number | null;
  method: string | null;
  reference: string | null;
  created_at: string;
  paid_at: string | null;
}

export interface Statement {
  opening_cents: number;
  closing_cents: number;
  data: ({
    at: string;
    type: string;
    amount_cents: number;
    /** After this entry */
    balance_cents: number;
    order: string | null;
    cycle: string | null;
    reference: string | null;
    note: string | null;
  })[];
}

export interface OwnTraderList {
  data: OwnTrader[];
  page: number;
  page_size: number;
  /** Matching rows on all pages */
  total: number;
}

export interface OwnTrader {
  id: string;
  platform: string;
  /** The trader's ID on the platform */
  external_id: string;
  country: string | null;
  promo_code: string | null;
  campaign: string | null;
  s1: string | null;
  signed_up_at: string | null;
  first_purchase_at: string | null;
  purchases: number;
  /** Sales less refunds and chargebacks */
  net_sales_cents: number;
  commission_cents: number;
  via: "link" | "promo" | "other";
  /** Sales being checked; they earn once approved */
  sales_in_review: number;
}

export interface Links {
  referral_code: string;
  /** Add c=campaign and s1 to s5 for your own sub-IDs */
  tracking_link: string;
  direct_link: string | null;
  short_links: ShortLink[];
  landing_pages: ({
    id: string;
    name: string;
    url: string;
    language: string | null;
  })[];
}

export interface ShortLink {
  id: string;
  code: string;
  url: string;
  name: string | null;
  campaign: string | null;
  is_active: boolean;
  created_at: string;
  clicks: number;
  signups: number;
  customers: number;
  commission_cents: number;
}

export interface ShortLinkCreated {
  id: string;
  code: string;
  url: string;
}

export interface ShortLinkInput {
  name?: string;
  campaign?: string;
  /** A page on the program's website */
  landing_url?: string;
  s1?: string;
  s2?: string;
  s3?: string;
  s4?: string;
  s5?: string;
}

export interface CampaignList {
  from: string;
  to: string;
  data: Campaign[];
}

export interface Campaign {
  id: string;
  key: string;
  name: string | null;
  status: string;
  created_at: string;
  clicks: number;
  signups: number;
  customers: number;
  commission_cents: number;
}

export interface CampaignCreated {
  id: string;
  key: string;
}

export interface CampaignInput {
  key: string;
  name?: string;
}

export interface OwnPromoCodeList {
  data: OwnPromoCode[];
}

export interface OwnPromoCode {
  id: string;
  code: string;
  description: string | null;
  /** PERCENTAGE or FIXED */
  discount_type: string;
  /** In percent, or an amount in currency units (20 is $20, not cents) */
  discount_value: number;
  currency: string;
  max_uses: number | null;
  is_active: boolean;
  starts_at: string | null;
  expires_at: string | null;
  /** ACTIVE, PAUSED, SCHEDULED, EXPIRED or USED_UP */
  state: string;
  uses: number;
  traders_won: number;
  net_sales_cents: number;
  commission_cents: number;
}

export interface CreativeList {
  data: Creative[];
}

export interface Creative {
  id: string;
  name: string;
  kind: string;
  description: string | null;
  file_url: string | null;
  external_url: string | null;
  width: number | null;
  height: number | null;
  language: string | null;
  countries: string[];
  tags: string[];
  subject: string | null;
  body: string | null;
  /** Your link for this creative, so its results are counted */
  link: string;
  published_at: string | null;
}

export interface LeadProductList {
  /** Show this wording to the visitor; send its version with each lead */
  consent: {
    version: number;
    text: string;
  } | null;
  consent_max_age_hours: number;
  data: LeadProduct[];
}

export interface LeadProduct {
  /** The offer: send it as offer_id */
  id: string;
  name: string;
  /** Countries it takes leads from; empty: every country */
  countries: string[];
  fields: {
    key: string;
    label: string;
    /** text, email, phone, country, select, number or date */
    type: string;
    required: boolean;
    options?: string[];
  }[];
  duplicate: {
    /** off, email, phone, either or both */
    match: string;
    days: number;
  };
  partner_daily_cap: number | null;
  partner_monthly_cap: number | null;
}

export interface LeadTaken {
  id: string;
  /** QUEUED (to be sent to the advertiser) or WAITING (kept) */
  state: string;
  created_at: string;
  /** True when this partner_lead_id was sent before: the same lead */
  again: boolean;
}

export interface LeadInput {
  offer_id: string;
  /** Your own ID: sending it again gives back the same lead instead of a new one */
  partner_lead_id?: string;
  /** The product’s fields by key; phone with + and the country code, country as ISO code */
  fields: Record<string, string | number>;
  /** The visitor agreed to the wording of that version */
  consent: {
    given: true;
    /** When the visitor agreed (ISO time) */
    at: string;
    /** The consent wording’s version */
    version: number;
  };
  language?: string;
  sub1?: string;
  sub2?: string;
  sub3?: string;
  sub4?: string;
  sub5?: string;
}

export interface LeadList {
  total: number;
  page: number;
  data: Lead[];
}

export interface Lead {
  id: string;
  partner_lead_id: string | null;
  created_at: string;
  offer_id: string;
  offer: string | null;
  /** REFUSED, WAITING, QUEUED, SENDING, SENT, REJECTED (by the advertiser), FAILED, UNCLEAR (being checked) or UNPLACED (no advertiser took it) */
  state: string;
  refusal: string | null;
  refusal_note: string | null;
  country: string | null;
  /** Masked */
  email: string;
  /** Masked */
  phone: string;
  /** The advertiser’s status, as a key of the program’s list */
  status: string | null;
  status_label: string | null;
  status_at: string | null;
}

/** Every call: what it takes and what it answers. */
export interface Operations {
  /** The key in use and what it may do. Any key. */
  getMe: {
    response: Me;
  };
  /** Partners, newest first. Needs a staff key with the scope `partners:read`. */
  listPartners: {
    query?: {
      /** Name, email, company or referral code */
      q?: string;
      /** Any of PENDING, ACTIVE, SUSPENDED, REJECTED, TERMINATED, separated by commas */
      status?: string;
      /** A staff ID, or none */
      manager_id?: string;
      /** A partner group ID, or none */
      group_id?: string;
      tag?: string;
      country?: string;
      /** Joined on or after this day */
      joined_from?: string;
      /** Joined on or before this day */
      joined_to?: string;
      /** 1 when left out. */
      page?: number;
      /** 50 when left out. */
      page_size?: number;
    };
    response: PartnerList;
  };
  /** One partner. Needs a staff key with the scope `partners:read`. */
  getPartner: {
    params: {
      id: string;
    };
    response: PartnerDetail;
  };
  /** Approve, reject, suspend, reactivate or terminate a partner. The partner gets the usual email. Anything but ACTIVE signs them out. Needs a staff key with the scope `partners:write`. */
  setPartnerStatus: {
    params: {
      id: string;
    };
    body: PartnerStatusInput;
    response: PartnerStatusResult;
  };
  /** Traders with their partner, purchases and commission. Needs a staff key with the scope `traders:read`. */
  listTraders: {
    query?: {
      /** The trader's platform ID */
      q?: string;
      partner_id?: string;
      /** none: no partner has them */
      attributed?: "yes" | "none";
      /** Has bought */
      customer?: "yes" | "no";
      country?: string;
      /** First seen on or after this day */
      from?: string;
      /** First seen on or before this day */
      to?: string;
      /** 1 when left out. */
      page?: number;
      /** 50 when left out. */
      page_size?: number;
    };
    response: TraderList;
  };
  /** Commissions, newest first. Needs a staff key with the scope `commissions:read`. */
  listCommissions: {
    query?: {
      status?: "PENDING" | "READY" | "IN_APPROVAL" | "APPROVED" | "PAID" | "REJECTED" | "REVERSED";
      partner_id?: string;
      /** Referral code, trader ID or event ID, or part of one */
      q?: string;
      /** next_cursor from the page before; leave out for the first page */
      cursor?: string;
      /** 50 when left out. */
      limit?: number;
    };
    response: CommissionList;
  };
  /** Platform events, newest first. Only for people who see every partner. Needs a staff key with the scope `events:read`. */
  listEvents: {
    query?: {
      status?: "RECEIVED" | "PROCESSED" | "UNATTRIBUTED" | "IGNORED" | "FAILED";
      type?: string;
      /** A whole trader, order or event ID */
      q?: string;
      /** next_cursor from the page before; leave out for the first page */
      cursor?: string;
      /** 50 when left out. */
      limit?: number;
    };
    response: EventList;
  };
  /** Payments to partners, newest first. Read only: payments are approved and sent in the back office. Needs a staff key with the scope `payments:read`. */
  listPayments: {
    query?: {
      status?: "IN_APPROVAL" | "ON_HOLD" | "APPROVED" | "PAID" | "FAILED" | "CARRIED" | "CANCELLED";
      partner_id?: string;
      /** Name, email, referral code or payment reference, or part of one */
      q?: string;
      /** next_cursor from the page before; leave out for the first page */
      cursor?: string;
      /** 50 when left out. */
      limit?: number;
    };
    response: PaymentList;
  };
  /** Promo codes, newest first. Needs a staff key with the scope `promo_codes:read`. */
  listPromoCodes: {
    response: PromoCodeList;
  };
  /** Make a promo code. Only for people who see every partner. The code is sent to the trading platform when a connected platform takes promo codes. Needs a staff key with the scope `promo_codes:write`. */
  createPromoCode: {
    body: PromoCodeInput;
    response: PromoCode;
  };
  /** Turn a promo code on or off, or change its limits. Only for people who see every partner. Needs a staff key with the scope `promo_codes:write`. */
  changePromoCode: {
    params: {
      id: string;
    };
    body: PromoCodeChange;
    response: PromoCode;
  };
  /** Totals for a period, grouped as asked. Needs a staff key with the scope `reports:read`. */
  staffReport: {
    query?: {
      /** One or two dimensions from report-options, separated by commas; day when left out */
      group_by?: string;
      /** Measures from report-options, separated by commas */
      measures?: string;
      /** A measure, or a dimension in group_by */
      sort?: string;
      dir?: "asc" | "desc";
      /** 1 when left out. */
      page?: number;
      /** 50 when left out. */
      page_size?: number;
      /** First day. Give from and to together, or period */
      from?: string;
      /** Last day */
      to?: string;
      /** A named period instead of from and to; see report-options */
      period?: string;
      /** A campaign ID, or ~ for none */
      campaign?: string;
      s1?: string;
      country?: string;
      /** A product ID */
      product?: string;
      /** One or more partner IDs, separated by commas */
      partner_id?: string;
      manager_id?: string;
      group_id?: string;
      tag?: string;
    };
    response: Report;
  };
  /** The measures, dimensions, periods and lists this key can ask for. Needs a staff key with the scope `reports:read`. */
  staffReportOptions: {
    response: ReportOptions;
  };
  /** The rows behind the totals. Some lists need a second scope: transactions needs sales:read, commissions needs commissions:read, payments needs payments:read. Needs a staff key with the scope `reports:read`. */
  staffReportList: {
    params: {
      list: "clicks" | "signups" | "transactions" | "commissions" | "payments";
    };
    query?: {
      /** First day. Give from and to together, or period */
      from?: string;
      /** Last day */
      to?: string;
      /** A named period instead of from and to; see report-options */
      period?: string;
      /** A campaign ID, or ~ for none */
      campaign?: string;
      s1?: string;
      country?: string;
      /** A product ID */
      product?: string;
      /** One or more partner IDs, separated by commas */
      partner_id?: string;
      manager_id?: string;
      group_id?: string;
      tag?: string;
      /** 1 when left out. */
      page?: number;
      /** 50 when left out. */
      page_size?: number;
    };
    response: ReportList;
  };
  /** Your balance and the next payment date. Needs a partner key with the scope `payments:read`. */
  getBalance: {
    response: Balance;
  };
  /** Your payments, newest first. Needs a partner key with the scope `payments:read`. */
  listOwnPayments: {
    response: OwnPaymentList;
  };
  /** Every change to your balance. Needs a partner key with the scope `payments:read`. */
  getStatement: {
    query?: {
      /** From this day */
      from?: string;
      /** Up to, not including, this day */
      to?: string;
    };
    response: Statement;
  };
  /** Your commissions in a period, newest first. Needs a partner key with the scope `commissions:read`. */
  listOwnCommissions: {
    query?: {
      /** First day. Give from and to together, or period */
      from?: string;
      /** Last day */
      to?: string;
      /** A named period instead of from and to; see report-options */
      period?: string;
      /** A campaign ID, or ~ for none */
      campaign?: string;
      s1?: string;
      country?: string;
      /** A product ID */
      product?: string;
      /** 1 when left out. */
      page?: number;
      /** 50 when left out. */
      page_size?: number;
    };
    response: ReportList;
  };
  /** The traders you brought. Needs a partner key with the scope `traders:read`. */
  listOwnTraders: {
    query?: {
      /** Part of the trader's platform ID */
      q?: string;
      /** 1: only those who bought */
      buyers?: "1";
      /** 1 when left out. */
      page?: number;
    };
    response: OwnTraderList;
  };
  /** Your totals for a period, grouped as asked. Needs a partner key with the scope `reports:read`. */
  ownReport: {
    query?: {
      /** One or two dimensions from report-options, separated by commas; day when left out */
      group_by?: string;
      /** Measures from report-options, separated by commas */
      measures?: string;
      /** A measure, or a dimension in group_by */
      sort?: string;
      dir?: "asc" | "desc";
      /** 1 when left out. */
      page?: number;
      /** 50 when left out. */
      page_size?: number;
      /** First day. Give from and to together, or period */
      from?: string;
      /** Last day */
      to?: string;
      /** A named period instead of from and to; see report-options */
      period?: string;
      /** A campaign ID, or ~ for none */
      campaign?: string;
      s1?: string;
      country?: string;
      /** A product ID */
      product?: string;
    };
    response: Report;
  };
  /** The measures, dimensions, periods and lists this key can ask for. Needs a partner key with the scope `reports:read`. */
  ownReportOptions: {
    response: ReportOptions;
  };
  /** The rows behind your totals. Some lists need a second scope: signups and transactions need traders:read, commissions needs commissions:read, payments needs payments:read. Needs a partner key with the scope `reports:read`. */
  ownReportList: {
    params: {
      list: "clicks" | "signups" | "transactions" | "commissions" | "payments";
    };
    query?: {
      /** First day. Give from and to together, or period */
      from?: string;
      /** Last day */
      to?: string;
      /** A named period instead of from and to; see report-options */
      period?: string;
      /** A campaign ID, or ~ for none */
      campaign?: string;
      s1?: string;
      country?: string;
      /** A product ID */
      product?: string;
      /** 1 when left out. */
      page?: number;
      /** 50 when left out. */
      page_size?: number;
    };
    response: ReportList;
  };
  /** Your tracking link, short links and the pages links can open. Needs a partner key with the scope `links:read`. */
  getLinks: {
    query?: {
      /** From this day; 30 days back when left out */
      from?: string;
      /** Up to and including this day; today when left out */
      to?: string;
    };
    response: Links;
  };
  /** Make a short link. Needs a partner key with the scope `links:write`. */
  createShortLink: {
    body: ShortLinkInput;
    response: ShortLinkCreated;
  };
  /** Your campaigns with their results in a period. Needs a partner key with the scope `links:read`. */
  listCampaigns: {
    query?: {
      /** From this day; 30 days back when left out */
      from?: string;
      /** Up to and including this day; today when left out */
      to?: string;
    };
    response: CampaignList;
  };
  /** Make a campaign. Needs a partner key with the scope `links:write`. */
  createCampaign: {
    body: CampaignInput;
    response: CampaignCreated;
  };
  /** Your promo codes and what they brought. Needs a partner key with the scope `promo_codes:read`. */
  listOwnPromoCodes: {
    response: OwnPromoCodeList;
  };
  /** Banners and other material with your link in it. Needs a partner key with the scope `creatives:read`. */
  listCreatives: {
    response: CreativeList;
  };
  /** The offers you may send leads to, their fields and the consent wording. Needs a partner key with the scope `leads:read`. */
  listLeadProducts: {
    response: LeadProductList;
  };
  /** Send a lead. The lead is checked (fields, country and phone rules, duplicates, caps, consent) and kept; the program forwards it to the advertiser. Send partner_lead_id so that sending again after a lost answer gives back the same lead. Needs a partner key with the scope `leads:write`. */
  sendLead: {
    body: LeadInput;
    response: LeadTaken;
  };
  /** The leads you sent, with their state and the advertiser’s status. Needs a partner key with the scope `leads:read`. */
  listLeads: {
    query?: {
      offer_id?: string;
      state?: string;
      page?: number | null;
    };
    response: LeadList;
  };
  /** One of your leads. Needs a partner key with the scope `leads:read`. */
  getLead: {
    params: {
      id: string;
    };
    response: Lead;
  };
}

export const OPERATIONS: Record<keyof Operations, { method: 'GET' | 'POST' | 'PATCH'; path: string }> = {
  getMe: { method: 'GET', path: '/me' },
  listPartners: { method: 'GET', path: '/admin/partners' },
  getPartner: { method: 'GET', path: '/admin/partners/{id}' },
  setPartnerStatus: { method: 'POST', path: '/admin/partners/{id}/status' },
  listTraders: { method: 'GET', path: '/admin/traders' },
  listCommissions: { method: 'GET', path: '/admin/commissions' },
  listEvents: { method: 'GET', path: '/admin/events' },
  listPayments: { method: 'GET', path: '/admin/payments' },
  listPromoCodes: { method: 'GET', path: '/admin/promo-codes' },
  createPromoCode: { method: 'POST', path: '/admin/promo-codes' },
  changePromoCode: { method: 'PATCH', path: '/admin/promo-codes/{id}' },
  staffReport: { method: 'GET', path: '/admin/reports' },
  staffReportOptions: { method: 'GET', path: '/admin/report-options' },
  staffReportList: { method: 'GET', path: '/admin/report-lists/{list}' },
  getBalance: { method: 'GET', path: '/partner/balance' },
  listOwnPayments: { method: 'GET', path: '/partner/payments' },
  getStatement: { method: 'GET', path: '/partner/statement' },
  listOwnCommissions: { method: 'GET', path: '/partner/commissions' },
  listOwnTraders: { method: 'GET', path: '/partner/traders' },
  ownReport: { method: 'GET', path: '/partner/reports' },
  ownReportOptions: { method: 'GET', path: '/partner/report-options' },
  ownReportList: { method: 'GET', path: '/partner/report-lists/{list}' },
  getLinks: { method: 'GET', path: '/partner/links' },
  createShortLink: { method: 'POST', path: '/partner/links' },
  listCampaigns: { method: 'GET', path: '/partner/campaigns' },
  createCampaign: { method: 'POST', path: '/partner/campaigns' },
  listOwnPromoCodes: { method: 'GET', path: '/partner/promo-codes' },
  listCreatives: { method: 'GET', path: '/partner/creatives' },
  listLeadProducts: { method: 'GET', path: '/partner/lead-products' },
  sendLead: { method: 'POST', path: '/partner/leads' },
  listLeads: { method: 'GET', path: '/partner/leads' },
  getLead: { method: 'GET', path: '/partner/leads/{id}' },
};
