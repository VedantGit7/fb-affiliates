/**
 * What staff save in the content kit's settings (SPEC BEY-18), one section at a time.
 */
import {
  BANNER_LAYOUTS,
  CONTENT_TYPES,
  type ContentSection,
  contrast,
  LOGO_VARIANTS,
} from '@fb/shared/content-kit';
import { z } from 'zod';

const key = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Keys use small letters, digits and -');
const colour = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Colours are written like #1D3266');
const lang = z
  .string()
  .trim()
  .regex(/^[a-z]{2}$/, 'Languages are two-letter codes, such as en');
const names = z.record(lang, z.string().trim().max(60)).optional();
const unique = <T>(items: T[], k: (t: T) => string) => new Set(items.map(k)).size === items.length;

export const sectionInput = {
  rules: z.object({
    enabled: z.boolean(),
    approval: z.boolean(),
    dailyLimit: z.number().int().min(0).max(1000),
    aiDailyLimit: z.number().int().min(0).max(1000),
    instructions: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .transform((s) => s || null),
    tones: z
      .array(
        z.object({
          key,
          label: z.string().trim().min(1, 'Give each tone a name').max(40),
          guide: z.string().trim().max(400),
          names,
        }),
      )
      .min(1, 'Keep at least one tone')
      .max(12)
      .refine((t) => unique(t, (x) => x.key), 'Two tones have the same key'),
  }),
  claims: z.object({
    allowedClaims: z
      .record(lang, z.array(z.string().trim().min(1).max(300)).max(40))
      .refine((r) => (r.en?.length ?? 0) > 0, 'Add at least one allowed claim in English'),
    forbiddenClaims: z
      .array(
        z.object({
          phrase: z.string().trim().min(2, 'A forbidden phrase needs at least two letters').max(120),
          why: z
            .string()
            .trim()
            .max(200)
            .nullable()
            .transform((s) => s || null),
        }),
      )
      .max(200),
  }),
  wording: z.object({
    riskWordings: z
      .array(
        z.object({
          language: lang,
          country: z
            .string()
            .trim()
            .toUpperCase()
            .regex(/^[A-Z]{2}$/, 'Countries are two-letter codes, such as ES')
            .nullable(),
          text: z.string().trim().min(20, 'Risk wording needs at least 20 characters').max(600),
        }),
      )
      .max(200)
      .refine(
        (w) => w.some((x) => x.language === 'en' && !x.country),
        'Keep a risk wording in English for every country',
      )
      .refine(
        (w) => unique(w, (x) => `${x.language}-${x.country ?? ''}`),
        'Two risk wordings are for the same language and country',
      ),
  }),
  offers: z.object({
    offers: z
      .array(
        z.object({
          key,
          active: z.boolean(),
          code: z
            .string()
            .trim()
            .max(40)
            .nullable()
            .transform((s) => s || null),
          until: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .nullable(),
          texts: z
            .record(
              lang,
              z.object({
                title: z.string().trim().min(1, 'Give the offer a title').max(80),
                details: z.string().trim().max(600),
              }),
            )
            .refine((t) => !!t.en, 'Every offer needs its English text'),
        }),
      )
      .max(30)
      .refine((o) => unique(o, (x) => x.key), 'Two offers have the same key'),
  }),
  kinds: z.object({
    kinds: z
      .array(
        z.object({
          key,
          label: z.string().trim().min(1).max(60),
          type: z.enum(CONTENT_TYPES),
          maxChars: z.number().int().min(100).max(10_000).nullable(),
          enabled: z.boolean(),
          names,
        }),
      )
      .min(1)
      .max(20)
      .refine((k) => unique(k, (x) => x.key), 'Two kinds have the same key')
      .refine((k) => k.every((x) => x.type === 'banner' || x.maxChars), 'Text kinds need a character limit'),
    sizes: z
      .array(z.object({ w: z.number().int().min(80).max(2000), h: z.number().int().min(50).max(2000) }))
      .min(1, 'Keep at least one banner size')
      .max(20)
      .refine((s) => unique(s, (x) => `${x.w}x${x.h}`), 'A banner size is there twice'),
  }),
  templates: z.object({
    templates: z
      .array(
        z.object({
          key,
          name: z.string().trim().min(1).max(60),
          layout: z.enum(BANNER_LAYOUTS),
          background: colour,
          text: colour,
          accent: colour,
          accentText: colour,
          logo: z.enum(LOGO_VARIANTS),
          active: z.boolean(),
          names,
        }),
      )
      .min(1, 'Keep at least one template')
      .max(30)
      .refine((t) => unique(t, (x) => x.key), 'Two templates have the same key')
      .refine(
        (t) =>
          t.every((x) => contrast(x.background, x.text) >= 4.5 && contrast(x.accent, x.accentText) >= 4.5),
        'Text must stand out from its background (contrast 4.5 or more)',
      ),
  }),
} satisfies Record<ContentSection, z.ZodType>;
