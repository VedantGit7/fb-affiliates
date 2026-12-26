/**
 * The public API's routes (API-1): one definition each, with the kind of key and the scope it
 * needs. The web app serves them (apps/web/src/lib/api-v1), and the OpenAPI document and the SDK's
 * types come from the same definitions, so they cannot drift apart.
 */

import type { PartnerScope, StaffScope } from '@fb/shared/api-scopes';
import { createRoute, type RouteConfig } from '@hono/zod-openapi';
import * as s from './schemas';

export const API_BASE = '/api/v1';

/** What a route needs: any key, or a staff or partner key with a scope. */
export type Access =
  | { audience: 'ANY' }
  | { audience: 'STAFF'; scope: StaffScope }
  | { audience: 'PARTNER'; scope: PartnerScope };

const ERRORS: Record<number, string> = {
  400: 'The request is not valid',
  401: 'No key, or a key that does not work',
  403: 'The key or the person it belongs to may not do this',
  404: 'Not found',
  409: 'Not possible in the current state',
  422: 'Refused: the answer says why (reason, field) and gives the refused lead’s ID',
  429: 'Too many calls: wait for the seconds in Retry-After',
};

interface Definition<R extends s.z.ZodType> {
  method: 'get' | 'post' | 'patch';
  path: string;
  operationId: string;
  tag: string;
  summary: string;
  description?: string;
  params?: s.z.ZodObject;
  query?: s.z.ZodObject;
  body?: s.z.ZodType;
  response: R;
  status?: 200 | 201;
  /** Error answers besides 400, 401, 403 and 429 */
  errors?: number[];
}

function define<const D extends Definition<s.z.ZodType>>(access: Access, d: D) {
  const scope = access.audience === 'ANY' ? null : access.scope;
  const config = {
    method: d.method,
    path: `${API_BASE}${d.path}`,
    operationId: d.operationId,
    tags: [d.tag],
    summary: d.summary,
    description: [
      d.description,
      scope ? `Needs a ${access.audience.toLowerCase()} key with the scope \`${scope}\`.` : 'Any key.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    security: [{ apiKey: [] }],
    request: {
      ...(d.params && { params: d.params }),
      ...(d.query && { query: d.query }),
      ...(d.body && { body: { required: true, content: { 'application/json': { schema: d.body } } } }),
    },
    responses: {
      [d.status ?? 200]: {
        description: 'Done',
        content: { 'application/json': { schema: d.response } },
      },
      ...Object.fromEntries(
        [400, 401, 403, 429, ...(d.errors ?? [])].map((code) => [
          code,
          {
            description: ERRORS[code] as string,
            content: { 'application/json': { schema: s.ErrorBody } },
          },
        ]),
      ),
    },
  } satisfies RouteConfig;
  return { ...d, access, route: createRoute(config) };
}

const staff = (scope: StaffScope) => ({ audience: 'STAFF', scope }) as const;
const partner = (scope: PartnerScope) => ({ audience: 'PARTNER', scope }) as const;

export const routes = {
  me: define(
    { audience: 'ANY' },
    {
      method: 'get',
      path: '/me',
      operationId: 'getMe',
      tag: 'Key',
      summary: 'The key in use and what it may do',
      response: s.Me,
    },
  ),

  // ── Staff ──
  listPartners: define(staff('partners:read'), {
    method: 'get',
    path: '/admin/partners',
    operationId: 'listPartners',
    tag: 'Staff: partners',
    summary: 'Partners, newest first',
    query: s.PartnersQuery,
    response: s.PartnerList,
  }),
  getPartner: define(staff('partners:read'), {
    method: 'get',
    path: '/admin/partners/{id}',
    operationId: 'getPartner',
    tag: 'Staff: partners',
    summary: 'One partner',
    params: s.IdParam,
    response: s.PartnerDetail,
    errors: [404],
  }),
  setPartnerStatus: define(staff('partners:write'), {
    method: 'post',
    path: '/admin/partners/{id}/status',
    operationId: 'setPartnerStatus',
    tag: 'Staff: partners',
    summary: 'Approve, reject, suspend, reactivate or terminate a partner',
    description: 'The partner gets the usual email. Anything but ACTIVE signs them out.',
    params: s.IdParam,
    body: s.PartnerStatusInput,
    response: s.PartnerStatusResult,
    errors: [404, 409],
  }),
  listTraders: define(staff('traders:read'), {
    method: 'get',
    path: '/admin/traders',
    operationId: 'listTraders',
    tag: 'Staff: sales',
    summary: 'Traders with their partner, purchases and commission',
    query: s.TradersQuery,
    response: s.TraderList,
  }),
  listCommissions: define(staff('commissions:read'), {
    method: 'get',
    path: '/admin/commissions',
    operationId: 'listCommissions',
    tag: 'Staff: sales',
    summary: 'Commissions, newest first',
    query: s.CommissionsQuery,
    response: s.CommissionList,
  }),
  listEvents: define(staff('events:read'), {
    method: 'get',
    path: '/admin/events',
    operationId: 'listEvents',
    tag: 'Staff: sales',
    summary: 'Platform events, newest first',
    description: 'Only for people who see every partner.',
    query: s.EventsQuery,
    response: s.EventList,
  }),
  listPayments: define(staff('payments:read'), {
    method: 'get',
    path: '/admin/payments',
    operationId: 'listPayments',
    tag: 'Staff: payments',
    summary: 'Payments to partners, newest first',
    description: 'Read only: payments are approved and sent in the back office.',
    query: s.PaymentsQuery,
    response: s.PaymentList,
  }),
  listPromoCodes: define(staff('promo_codes:read'), {
    method: 'get',
    path: '/admin/promo-codes',
    operationId: 'listPromoCodes',
    tag: 'Staff: promo codes',
    summary: 'Promo codes, newest first',
    response: s.PromoCodeList,
  }),
  createPromoCode: define(staff('promo_codes:write'), {
    method: 'post',
    path: '/admin/promo-codes',
    operationId: 'createPromoCode',
    tag: 'Staff: promo codes',
    summary: 'Make a promo code',
    description:
      'Only for people who see every partner. The code is sent to the trading platform when a connected platform takes promo codes.',
    body: s.PromoCodeInput,
    response: s.PromoCode,
    status: 201,
    errors: [404, 409],
  }),
  changePromoCode: define(staff('promo_codes:write'), {
    method: 'patch',
    path: '/admin/promo-codes/{id}',
    operationId: 'changePromoCode',
    tag: 'Staff: promo codes',
    summary: 'Turn a promo code on or off, or change its limits',
    description: 'Only for people who see every partner.',
    params: s.IdParam,
    body: s.PromoCodeChange,
    response: s.PromoCode,
    errors: [404],
  }),
  staffReport: define(staff('reports:read'), {
    method: 'get',
    path: '/admin/reports',
    operationId: 'staffReport',
    tag: 'Staff: reports',
    summary: 'Totals for a period, grouped as asked',
    query: s.StaffReportQuery,
    response: s.Report,
  }),
  staffReportOptions: define(staff('reports:read'), {
    method: 'get',
    path: '/admin/report-options',
    operationId: 'staffReportOptions',
    tag: 'Staff: reports',
    summary: 'The measures, dimensions, periods and lists this key can ask for',
    response: s.ReportOptions,
  }),
  staffReportList: define(staff('reports:read'), {
    method: 'get',
    path: '/admin/report-lists/{list}',
    operationId: 'staffReportList',
    tag: 'Staff: reports',
    summary: 'The rows behind the totals',
    description:
      'Some lists need a second scope: transactions needs sales:read, commissions needs commissions:read, payments needs payments:read.',
    params: s.ListParam,
    query: s.StaffListQuery,
    response: s.ReportListResult,
  }),

  // ── Partners ──
  getBalance: define(partner('payments:read'), {
    method: 'get',
    path: '/partner/balance',
    operationId: 'getBalance',
    tag: 'Partner: money',
    summary: 'Your balance and the next payment date',
    response: s.Balance,
  }),
  listOwnPayments: define(partner('payments:read'), {
    method: 'get',
    path: '/partner/payments',
    operationId: 'listOwnPayments',
    tag: 'Partner: money',
    summary: 'Your payments, newest first',
    response: s.OwnPaymentList,
  }),
  getStatement: define(partner('payments:read'), {
    method: 'get',
    path: '/partner/statement',
    operationId: 'getStatement',
    tag: 'Partner: money',
    summary: 'Every change to your balance',
    query: s.StatementQuery,
    response: s.Statement,
  }),
  listOwnCommissions: define(partner('commissions:read'), {
    method: 'get',
    path: '/partner/commissions',
    operationId: 'listOwnCommissions',
    tag: 'Partner: money',
    summary: 'Your commissions in a period, newest first',
    query: s.OwnListQuery,
    response: s.ReportListResult,
  }),
  listOwnTraders: define(partner('traders:read'), {
    method: 'get',
    path: '/partner/traders',
    operationId: 'listOwnTraders',
    tag: 'Partner: results',
    summary: 'The traders you brought',
    query: s.OwnTradersQuery,
    response: s.OwnTraderList,
  }),
  ownReport: define(partner('reports:read'), {
    method: 'get',
    path: '/partner/reports',
    operationId: 'ownReport',
    tag: 'Partner: results',
    summary: 'Your totals for a period, grouped as asked',
    query: s.OwnReportQuery,
    response: s.Report,
  }),
  ownReportOptions: define(partner('reports:read'), {
    method: 'get',
    path: '/partner/report-options',
    operationId: 'ownReportOptions',
    tag: 'Partner: results',
    summary: 'The measures, dimensions, periods and lists this key can ask for',
    response: s.ReportOptions,
  }),
  ownReportList: define(partner('reports:read'), {
    method: 'get',
    path: '/partner/report-lists/{list}',
    operationId: 'ownReportList',
    tag: 'Partner: results',
    summary: 'The rows behind your totals',
    description:
      'Some lists need a second scope: signups and transactions need traders:read, commissions needs commissions:read, payments needs payments:read.',
    params: s.ListParam,
    query: s.OwnListQuery,
    response: s.ReportListResult,
  }),
  getLinks: define(partner('links:read'), {
    method: 'get',
    path: '/partner/links',
    operationId: 'getLinks',
    tag: 'Partner: promotion',
    summary: 'Your tracking link, short links and the pages links can open',
    query: s.PeriodQuery,
    response: s.Links,
  }),
  createShortLink: define(partner('links:write'), {
    method: 'post',
    path: '/partner/links',
    operationId: 'createShortLink',
    tag: 'Partner: promotion',
    summary: 'Make a short link',
    body: s.ShortLinkInput,
    response: s.ShortLinkCreated,
    status: 201,
  }),
  listCampaigns: define(partner('links:read'), {
    method: 'get',
    path: '/partner/campaigns',
    operationId: 'listCampaigns',
    tag: 'Partner: promotion',
    summary: 'Your campaigns with their results in a period',
    query: s.PeriodQuery,
    response: s.CampaignList,
  }),
  createCampaign: define(partner('links:write'), {
    method: 'post',
    path: '/partner/campaigns',
    operationId: 'createCampaign',
    tag: 'Partner: promotion',
    summary: 'Make a campaign',
    body: s.CampaignInput,
    response: s.CampaignCreated,
    status: 201,
    errors: [409],
  }),
  listOwnPromoCodes: define(partner('promo_codes:read'), {
    method: 'get',
    path: '/partner/promo-codes',
    operationId: 'listOwnPromoCodes',
    tag: 'Partner: promotion',
    summary: 'Your promo codes and what they brought',
    response: s.OwnPromoCodeList,
  }),
  listCreatives: define(partner('creatives:read'), {
    method: 'get',
    path: '/partner/creatives',
    operationId: 'listCreatives',
    tag: 'Partner: promotion',
    summary: 'Banners and other material with your link in it',
    response: s.CreativeList,
  }),
  listLeadProducts: define(partner('leads:read'), {
    method: 'get',
    path: '/partner/lead-products',
    operationId: 'listLeadProducts',
    tag: 'Partner: leads',
    summary: 'The offers you may send leads to, their fields and the consent wording',
    response: s.LeadProductList,
  }),
  sendLead: define(partner('leads:write'), {
    method: 'post',
    path: '/partner/leads',
    operationId: 'sendLead',
    tag: 'Partner: leads',
    summary: 'Send a lead',
    description:
      'The lead is checked (fields, country and phone rules, duplicates, caps, consent) and kept; the program forwards it to the advertiser. Send partner_lead_id so that sending again after a lost answer gives back the same lead.',
    body: s.LeadInput,
    response: s.LeadTaken,
    status: 201,
    errors: [404, 422],
  }),
  listLeads: define(partner('leads:read'), {
    method: 'get',
    path: '/partner/leads',
    operationId: 'listLeads',
    tag: 'Partner: leads',
    summary: 'The leads you sent, with their state and the advertiser’s status',
    query: s.LeadsQuery,
    response: s.LeadList,
  }),
  getLead: define(partner('leads:read'), {
    method: 'get',
    path: '/partner/leads/{id}',
    operationId: 'getLead',
    tag: 'Partner: leads',
    summary: 'One of your leads',
    params: s.IdParam,
    response: s.Lead,
    errors: [404],
  }),
} as const;

export type Routes = typeof routes;
export type RouteKey = keyof Routes;
