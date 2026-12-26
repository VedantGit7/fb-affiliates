/**
 * What staff may save for each third-party app (APP-1). The settings are checked here; what can
 * never change (blocked pages, the simulator without APPS_ALLOW_LIVE) is in @fb/shared/apps.
 */
import {
  APP_PAGE_PATHS,
  AUDIENCES,
  accountIdProblem,
  CHAT_PROVIDERS,
  CRM_FIELDS,
  HTTPS_ORIGIN,
  isBlockedPage,
  TOUR_TARGET,
} from '@fb/shared/apps';
import { z } from 'zod';

const lang = z.string().regex(/^[a-z]{2}$/);
const texts = (max: number) =>
  z
    .record(lang, z.string().trim().max(max))
    .refine((t) => !!t.en?.trim(), 'Write the English text; other languages may stay empty');
const country = z.string().regex(/^[A-Z]{2}$/, 'Countries are two-letter codes, like DE');
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Keys are lower-case letters, digits and dashes');
const unique = <T>(list: T[], by: (x: T) => string) => new Set(list.map(by)).size === list.length;

const reach = {
  audiences: z.array(z.enum(AUDIENCES)).max(3),
  countries: z.array(country).max(250),
  pages: z
    .array(z.string())
    .max(50)
    .refine(
      (p) => p.every((x) => APP_PAGE_PATHS.includes(x) && !isBlockedPage(x)),
      'Choose pages from the list',
    ),
};
/** Outside scripts never reach staff: the back office is closed to them */
const noStaff = (a: readonly string[]) => !a.includes('staff');

export const chatInput = z
  .object({
    enabled: z.boolean(),
    provider: z.enum(CHAT_PROVIDERS),
    accountId: z.string().trim().max(64),
    identify: z.boolean(),
    ...reach,
    /** A new identity secret (Intercom); null removes it; left out keeps it */
    secret: z.string().trim().min(16).max(200).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    const p = accountIdProblem(v.provider, v.accountId);
    if (p) ctx.addIssue({ code: 'custom', message: p });
    if (v.enabled && !v.accountId)
      ctx.addIssue({ code: 'custom', message: 'Enter the account ID before switching the chat on' });
    if (!noStaff(v.audiences))
      ctx.addIssue({ code: 'custom', message: 'Outside scripts never load in the back office' });
    if (v.enabled && (!v.audiences.length || !v.pages.length))
      ctx.addIssue({ code: 'custom', message: 'Choose who gets the chat and at least one page' });
  });

export const gtmInput = z
  .object({
    enabled: z.boolean(),
    containerId: z.string().trim().toUpperCase().max(20),
    extraOrigins: z
      .array(z.string().trim().toLowerCase())
      .max(20)
      .refine(
        (o) => o.every((x) => HTTPS_ORIGIN.test(x)),
        'Addresses look like https://example.com, without a path',
      ),
    sendPartner: z.boolean(),
    ...reach,
  })
  .superRefine((v, ctx) => {
    const p = accountIdProblem('gtm', v.containerId);
    if (p) ctx.addIssue({ code: 'custom', message: p });
    if (v.enabled && !v.containerId)
      ctx.addIssue({ code: 'custom', message: 'Enter the container ID before switching the tag manager on' });
    if (!noStaff(v.audiences))
      ctx.addIssue({ code: 'custom', message: 'Outside scripts never load in the back office' });
    if (v.enabled && (!v.audiences.length || !v.pages.length))
      ctx.addIssue({ code: 'custom', message: 'Choose who gets the tag manager and at least one page' });
  });

const property = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,99}$/, 'CRM property names are lower-case letters, digits and _');
export const crmInput = z
  .object({
    enabled: z.boolean(),
    provider: z.literal('hubspot'),
    fields: z
      .array(
        z.object({
          key: z.enum(CRM_FIELDS.map((f) => f.key) as [string, ...string[]]),
          property,
          on: z.boolean(),
        }),
      )
      .max(CRM_FIELDS.length),
    statuses: z
      .array(z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED', 'PENDING', 'REJECTED', 'TERMINATED']))
      .min(1),
    countries: z.array(country).max(250),
    everyMinutes: z.number().int().min(15).max(10_080),
    /** A new access token; null removes it; left out keeps it */
    token: z.string().trim().min(10).max(500).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (!unique(v.fields, (f) => f.key)) ctx.addIssue({ code: 'custom', message: 'Each field once' });
    if (!unique(v.fields, (f) => f.property))
      ctx.addIssue({ code: 'custom', message: 'Each CRM property once' });
    const email = v.fields.find((f) => f.key === 'email');
    if (!email?.on || email.property !== 'email')
      ctx.addIssue({
        code: 'custom',
        message: 'The email goes to the property “email”: it finds the contact',
      });
  });

const step = z.object({
  page: z
    .string()
    .regex(
      /^\/(admin|affiliate)(\/[a-z0-9-]+)*$/,
      'A page of the portal or the back office, like /affiliate/links',
    ),
  target: z
    .string()
    .trim()
    .max(200)
    .regex(TOUR_TARGET, 'A CSS selector, like [data-tour="/affiliate/links"]'),
  title: texts(80),
  text: texts(600),
});
export const toursInput = z.object({
  enabled: z.boolean(),
  tours: z
    .array(
      z
        .object({
          key,
          name: z.string().trim().min(1).max(80),
          audience: z.enum(['partners', 'staff']),
          active: z.boolean(),
          version: z.number().int().min(1).max(10_000),
          steps: z.array(step).min(1).max(20),
        })
        .refine(
          (t) => t.steps.every((s) => s.page.startsWith(t.audience === 'staff' ? '/admin' : '/affiliate')),
          'A tour for partners runs in the portal, one for staff in the back office',
        ),
    )
    .max(30)
    .refine((t) => unique(t, (x) => x.key), 'Each tour needs its own key'),
});

export const chatbotInput = z
  .object({
    enabled: z.boolean(),
    audiences: z.array(z.enum(AUDIENCES)).max(3),
    dailyLimit: z.number().int().min(1).max(500),
    welcome: texts(300),
    unknown: texts(400),
    articles: z
      .array(
        z.object({
          key,
          audience: z.enum(['partners', 'staff', 'all']),
          active: z.boolean(),
          title: texts(120),
          body: texts(4000),
        }),
      )
      .max(200)
      .refine((a) => unique(a, (x) => x.key), 'Each help text needs its own key')
      .refine(
        (a) => a.every((x) => !Object.values(x.body).some((b) => /[^\s@]+@[^\s@]+\.[^\s@]+/.test(b))),
        'Help texts may not hold email addresses (nothing with one is sent to the AI); put contacts in the “when it does not know” text',
      ),
  })
  .superRefine((v, ctx) => {
    if (v.enabled && !v.audiences.length)
      ctx.addIssue({ code: 'custom', message: 'Choose who gets the help chatbot' });
  });

export const APP_INPUTS = {
  chat: chatInput,
  gtm: gtmInput,
  crm: crmInput,
  tours: toursInput,
  chatbot: chatbotInput,
};
