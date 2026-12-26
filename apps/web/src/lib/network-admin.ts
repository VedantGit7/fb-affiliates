/**
 * Network mode in the back office (P4 steps 4.10 and 4.11, NET-1 to NET-6): what staff may send
 * for advertisers, contacts, logins, offers, goals, the marketplace, invoices and the brand's
 * lists, and how rows are shown. The
 * routes under /api/admin/network use these; every change is audited with before and after.
 */
import { COUNTRY_CODES } from '@fb/shared/countries';
import {
  checkFieldValues,
  fieldsProblem,
  GOAL_EVENTS,
  LINK_MACROS,
  landingProblem,
  linkPatternProblem,
  OFFER_SHOWS,
  portalTextsProblem,
  questionsProblem,
  readAdvertiserInvoiceSettings,
  readAdvertiserSees,
  readFields,
  readStatuses,
  statusesProblem,
} from '@fb/shared/offers';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export { LINK_MACROS };

export const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
export const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? 'Invalid input';

export async function audit(
  request: NextRequest,
  action: string,
  objectType: string,
  objectId: string,
  before: unknown,
  after: unknown,
) {
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action,
    objectType,
    objectId,
    payload: { before: before ?? null, after: after ?? null },
  });
}

/** The brand's lists, or the examples when staff have not set them */
export async function networkLists(brandId = brandNow()) {
  const row = await prisma.networkSettings.findUnique({ where: { brandId } });
  return { statuses: readStatuses(row?.advertiserStatuses), fields: readFields(row?.advertiserFields) };
}

/** What advertisers see in their portal, and the brand's advertiser invoice settings (examples at first) */
export async function advertiserPortalSettings(brandId = brandNow()) {
  const row = await prisma.networkSettings.findUnique({
    where: { brandId },
    select: { advertiserSees: true, invoiceSettings: true },
  });
  return {
    advertiserSees: readAdvertiserSees(row?.advertiserSees),
    invoiceSettings: readAdvertiserInvoiceSettings(row?.invoiceSettings),
  };
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters`)
    .transform((s) => s || null)
    .nullable()
    .optional();
const cap = z.number().int().min(0, 'A cap is 0 or more').max(10_000_000).nullable().optional();
const money = z
  .number()
  .min(0, 'An amount is 0 or more')
  .max(100_000_000)
  .nullable()
  .optional()
  .transform((v) => (v == null ? v : Math.round(v * 100)));
const https = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => !landingProblem(u), { message: 'Use an https:// address' });

export const settingsInput = z
  .object({ advertiserStatuses: z.unknown(), advertiserFields: z.unknown() })
  .strict()
  .superRefine((v, ctx) => {
    const a = statusesProblem(v.advertiserStatuses);
    if (a) ctx.addIssue({ code: 'custom', message: a, path: ['advertiserStatuses'] });
    const b = fieldsProblem(v.advertiserFields);
    if (b) ctx.addIssue({ code: 'custom', message: b, path: ['advertiserFields'] });
  });

export const categoryInput = z
  .object({
    name: z.string().trim().min(1, 'Give the category a name').max(60),
    sortOrder: z.number().int().min(0).max(999).optional(),
  })
  .strict();

export const advertiserInput = z
  .object({
    name: z.string().trim().min(1, 'Give the advertiser a name').max(120),
    companyName: text(200),
    website: z
      .string()
      .trim()
      .max(500)
      .refine((u) => !u || /^https?:\/\/[^\s]+$/.test(u), { message: 'A website starts with https://' })
      .transform((s) => s || null)
      .nullable()
      .optional(),
    status: z.string().trim().min(1).max(40),
    notes: text(4000),
    customFields: z.record(z.string(), z.unknown()).optional(),
    dailyCap: cap,
    monthlyCap: cap,
    // In the brand's currency (units, e.g. 2500 = 2,500.00); stored in cents
    monthlyBudget: money,
    // Who its invoices are made out to (NET-6)
    billingAddress: text(500),
    billingEmail: z
      .string()
      .trim()
      .max(200)
      .refine((e) => !e || z.email().safeParse(e).success, {
        message: 'The billing email is not an email address',
      })
      .transform((s) => s || null)
      .nullable()
      .optional(),
    taxId: text(60),
  })
  .strict();

export const contactInput = z
  .object({
    name: z.string().trim().min(1, 'Give the contact a name').max(120),
    email: z
      .string()
      .trim()
      .max(200)
      .refine((e) => !e || z.email().safeParse(e).success, { message: 'This is not an email address' })
      .transform((s) => s || null)
      .nullable()
      .optional(),
    phone: text(40),
    role: text(80),
    isPrimary: z.boolean().optional(),
  })
  .strict();

const countries = z
  .array(z.string().trim().toUpperCase())
  .max(300)
  .refine((l) => l.every((c) => (COUNTRY_CODES as readonly string[]).includes(c)), {
    message: 'Use two-letter country codes such as ES or MX',
  })
  .transform((l) => [...new Set(l)].sort());

const LANG = /^(default|[a-z]{2})$/;

export const offerInput = z
  .object({
    advertiserId: z.string().min(1).max(40),
    categoryId: z.string().max(40).nullable().optional(),
    name: z.string().trim().min(1, 'Give the offer a name').max(160),
    description: text(4000),
    status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']),
    visibility: z.enum(['PUBLIC', 'PRIVATE']),
    countries: countries.optional(),
    linkPattern: z
      .string()
      .trim()
      .refine((p) => !linkPatternProblem(p), { message: 'Check the link pattern' })
      .optional(),
    fallbackUrl: https
      .or(z.literal('').transform(() => null))
      .nullable()
      .optional(),
    dailyCap: cap,
    monthlyCap: cap,
    monthlyBudget: money,
    holdDays: z.number().int().min(0).max(365).nullable().optional(),
    landingPages: z
      .array(
        z
          .object({
            language: z
              .string()
              .trim()
              .toLowerCase()
              .regex(LANG, 'A language is default or a two-letter code'),
            url: https,
          })
          .strict(),
      )
      .max(40)
      .refine((l) => new Set(l.map((p) => p.language)).size === l.length, {
        message: 'One landing page per language',
      })
      .optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const p = v.linkPattern ? linkPatternProblem(v.linkPattern) : null;
    if (p) ctx.addIssue({ code: 'custom', message: p, path: ['linkPattern'] });
  });

const payoutValue = z.number().min(0, 'A payout is 0 or more').max(1_000_000);
export const goalInput = z
  .object({
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, 'A goal key is lower-case letters, digits and _ (e.g. ftd)'),
    name: z.string().trim().min(1, 'Give the goal a name').max(80),
    eventType: z.enum(GOAL_EVENTS),
    firstOnly: z.boolean(),
    advertiserType: z.enum(['FIXED', 'PERCENT']),
    advertiserValue: payoutValue,
    partnerType: z.enum(['FIXED', 'PERCENT']),
    partnerValue: payoutValue,
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(999).optional(),
  })
  .strict()
  .superRefine((g, ctx) => {
    for (const side of ['advertiser', 'partner'] as const)
      if (g[`${side}Type`] === 'PERCENT' && g[`${side}Value`] > 100)
        ctx.addIssue({ code: 'custom', message: 'A percentage is at most 100', path: [`${side}Value`] });
    if (
      (g.advertiserType === 'PERCENT' || g.partnerType === 'PERCENT') &&
      !['PURCHASE', 'RESET', 'TRADER_PAYOUT'].includes(g.eventType)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'A percentage needs an amount: use it for purchases, resets or trader payouts',
        path: ['eventType'],
      });
  });

/** The advertiser's own field values, checked against the brand's fields */
export async function checkedFields(values: Record<string, unknown> | undefined) {
  const { fields } = await networkLists();
  return checkFieldValues(fields, values ?? {});
}

/** The status key must be one of the brand's */
export async function statusKnown(key: string) {
  const { statuses } = await networkLists();
  return statuses.some((s) => s.key === key);
}

export const money2 = (cents: number | null | undefined) => (cents == null ? null : cents / 100);

/** A goal for staff (both sides of the payout) */
export function presentGoal(g: {
  id: string;
  key: string;
  name: string;
  eventType: string;
  firstOnly: boolean;
  advertiserType: string;
  advertiserValue: unknown;
  partnerType: string;
  partnerValue: unknown;
  isActive: boolean;
  sortOrder: number;
}) {
  return {
    id: g.id,
    key: g.key,
    name: g.name,
    eventType: g.eventType,
    firstOnly: g.firstOnly,
    advertiserType: g.advertiserType,
    advertiserValue: Number(g.advertiserValue),
    partnerType: g.partnerType,
    partnerValue: Number(g.partnerValue),
    isActive: g.isActive,
    sortOrder: g.sortOrder,
  };
}

/** Money of a set of conversions: what advertisers pay, partners and masters get, and the margin */
export function conversionTotals(
  rows: {
    status: string;
    advertiserCents: number;
    advertiserReversedCents: number;
    partnerCents: number;
    partnerReversedCents: number;
    overrideCents: number;
    overrideReversedCents: number;
    marginCents: number;
  }[],
) {
  const t = { results: 0, refused: 0, advertiserCents: 0, partnerCents: 0, overrideCents: 0, marginCents: 0 };
  for (const r of rows) {
    if (r.status === 'OVER_CAP' || r.status === 'REFUSED') {
      t.refused++;
      continue;
    }
    t.results++;
    t.advertiserCents += r.advertiserCents - r.advertiserReversedCents;
    t.partnerCents += r.partnerCents - r.partnerReversedCents;
    t.overrideCents += r.overrideCents - r.overrideReversedCents;
    t.marginCents += r.marginCents;
  }
  return t;
}

/** How an offer shows in the marketplace and how partners join it (NET-3) */
export const marketplaceInput = z
  .object({
    joining: z.enum(['OPEN', 'AUTO', 'REVIEW']),
    portalTexts: z.unknown(),
    // Any left out are shown
    shows: z.partialRecord(z.enum(OFFER_SHOWS), z.boolean()),
    questions: z.unknown(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const a = portalTextsProblem(v.portalTexts);
    if (a) ctx.addIssue({ code: 'custom', message: a, path: ['portalTexts'] });
    const b = questionsProblem(v.questions);
    if (b) ctx.addIssue({ code: 'custom', message: b, path: ['questions'] });
  });

/** What advertisers see in their portal, and the brand's advertiser invoices (NET-1, NET-6) */
export const advertiserPortalInput = z
  .object({
    advertiserSees: z
      .object({
        partner: z.enum(['none', 'code', 'name']),
        country: z.boolean(),
        refused: z.boolean(),
        caps: z.boolean(),
        trader: z.boolean(),
      })
      .strict(),
    invoiceSettings: z
      .object({
        prefix: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9-]{1,12}$/, 'A prefix is 1 to 12 letters, digits or -'),
        startAt: z.number().int().min(1, 'Numbers start at 1 or more').max(999_999),
        termsDays: z.number().int().min(0, 'Payment terms are 0 days or more').max(365),
        notes: z.string().max(2000, 'At most 2000 characters'),
        footer: z.string().max(2000, 'At most 2000 characters'),
      })
      .strict(),
  })
  .strict();

/** An advertiser login (NET-1) */
export const advertiserLoginInput = z
  .object({
    name: z.string().trim().min(1, 'Give the login a name').max(120),
    email: z.email('This is not an email address').trim().toLowerCase().max(200),
  })
  .strict();
