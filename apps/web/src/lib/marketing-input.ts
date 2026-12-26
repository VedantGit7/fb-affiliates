/** Input for landing pages and UTM templates (MKT-4, TRK-10, BEY-8), staff and partners. */
import { isLanguage, parseDomain } from '@fb/shared/marketing';
import { z } from 'zod';

const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

export const landingPageInput = z.object({
  name: z.string().trim().min(1, 'Give the page a name').max(120),
  url: z.string().trim().max(2048).url('Enter a full address, e.g. https://fundedbeyond.com/challenges'),
  description: z.preprocess(blank, z.string().trim().max(500).nullable().optional()),
  language: z.preprocess(
    blank,
    z
      .string()
      .trim()
      .toLowerCase()
      .refine(isLanguage, 'Choose a language from the list')
      .nullable()
      .optional(),
  ),
  countries: z
    .array(
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{2}$/, 'Countries are two-letter codes, e.g. GB'),
    )
    .max(250)
    .optional(),
  productId: z.preprocess(blank, z.string().max(40).nullable().optional()),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

const utmValue = z.preprocess(blank, z.string().trim().max(255).nullable().optional());
export const utmTemplateInput = z
  .object({
    name: z.string().trim().min(1, 'Give the template a name').max(80),
    source: utmValue,
    medium: utmValue,
    campaign: utmValue,
    term: utmValue,
    content: utmValue,
  })
  .refine((t) => t.source || t.medium || t.campaign || t.term || t.content, 'Fill in at least one UTM value');

/** A host for the allowed list: a domain, or *.domain for all its subdomains. */
export const hostInput = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v, ctx) => {
    const wild = v.startsWith('*.');
    const r = parseDomain(wild ? v.slice(2) : v);
    if ('error' in r) {
      ctx.addIssue({ code: 'custom', message: `${v}: ${r.error}` });
      return z.NEVER;
    }
    return wild ? `*.${r.domain}` : r.domain;
  });
