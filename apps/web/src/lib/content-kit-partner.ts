/**
 * The partner side of the content kit (SPEC BEY-18): what a partner may choose from, their limits,
 * and the plain messages they get when the AI cannot help.
 */
import type { PrismaClient } from '@fb/db';
import { type ContentKitSettings, pickWording } from '@fb/shared/content-kit';
import { z } from 'zod';
import { offerOpen } from './content-kit';

type Db = PrismaClient;

export const dayStart = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export async function usage(db: Db, affiliateId: string, now = new Date()) {
  const since = dayStart(now);
  const [made, ai] = await Promise.all([
    db.contentItem.count({ where: { affiliateId, createdAt: { gte: since } } }),
    db.aiRun.count({ where: { affiliateId, kind: 'content', createdAt: { gte: since } } }),
  ]);
  return { made, ai };
}

/** Languages a partner can make content in: those switched on that have risk wording. */
export function kitLanguages(kit: ContentKitSettings, offered: readonly string[]): string[] {
  return offered.filter((l) => kit.riskWordings.some((w) => w.language === l));
}

/** What the partner's screens may show of the settings. */
export function partnerOptions(kit: ContentKitSettings, offered: readonly string[], now = new Date()) {
  return {
    approval: kit.approval,
    kinds: kit.kinds
      .filter((k) => k.enabled)
      .map(({ key, label, names, type, maxChars }) => ({ key, label, names, type, maxChars })),
    sizes: kit.sizes.map((s) => `${s.w}x${s.h}`),
    templates: kit.templates.filter((t) => t.active),
    tones: kit.tones.map(({ key, label, names }) => ({ key, label, names })),
    offers: kit.offers
      .filter((o) => offerOpen(o, now))
      .map(({ key, code, until, texts }) => ({ key, code, until, texts })),
    languages: kitLanguages(kit, offered),
    claims: kit.allowedClaims,
    forbidden: kit.forbiddenClaims.map((f) => f.phrase),
    limits: { daily: kit.dailyLimit, ai: kit.aiDailyLimit },
  };
}

export const createInput = z.object({
  kind: z.string().max(40),
  language: z.string().regex(/^[a-z]{2}$/),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable()
    .optional(),
  offerKey: z.string().max(40).nullable().optional(),
  tone: z.string().max(40).nullable().optional(),
  templateKey: z.string().max(40).nullable().optional(),
  size: z.string().max(9).nullable().optional(),
  ai: z.boolean().default(true),
});

export const editInput = z
  .object({
    body: z.string().max(10_000),
    headline: z.string().trim().max(200),
    cta: z.string().trim().max(60),
    templateKey: z.string().max(40),
    size: z.string().max(9),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable(),
  })
  .partial();

/** What the partner sees when the AI could not write (staff see the reason in AI reports → History). */
export function aiMessage(status: string): string {
  return status === 'blocked'
    ? 'The AI’s text did not pass our checks, so it is not shown. Try again or write your own.'
    : 'The AI cannot write right now. Write your own text or try again later.';
}

export function wordingFor(kit: ContentKitSettings, language: string, country: string | null | undefined) {
  return pickWording(kit.riskWordings, language, country);
}
