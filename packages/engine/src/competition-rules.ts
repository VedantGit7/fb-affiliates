/** Checking a competition's rules (SPEC GAM-2). What they mean is in @fb/shared/competitions. */
import {
  type CompetitionRules,
  MAX_PLACE,
  MAX_PRIZES,
  MAX_SCORE_ITEMS,
  TIE_RULES,
} from '@fb/shared/competitions';
import { KPI_KEY_PATTERN } from '@fb/shared/kpi';
import { z } from 'zod';

const kpi = z.string().regex(KPI_KEY_PATTERN, 'not a KPI key');
const place = z.number().int().min(1, 'A place is 1 or more').max(MAX_PLACE);

export const competitionRulesSchema = z
  .object({
    score: z
      .array(
        z
          .object({
            kpi,
            points: z
              .union([z.string(), z.number()])
              .transform((v) => String(v).trim())
              .refine((v) => /^-?\d{1,7}(\.\d{1,4})?$/.test(v) && Number(v) !== 0, {
                message: 'Points are a number other than 0, with at most four decimals',
              }),
            per: z.number().positive('“For each” needs an amount above 0').max(1e12),
          })
          .strict(),
      )
      .min(1, 'The score needs at least one result to count')
      .max(MAX_SCORE_ITEMS),
    tie: z.enum(TIE_RULES),
    tieKpi: kpi.nullable().default(null),
    minPoints: z.number().int().min(1).max(1e12).nullable().default(null),
    countFrom: z.enum(['START', 'JOINED']).default('START'),
    prizes: z
      .array(
        z
          .object({
            id: z.string().min(1).max(40),
            from: place,
            to: place,
            cents: z.number().int().min(1).max(100_000_000).nullable().default(null),
            text: z
              .string()
              .trim()
              .max(200)
              .nullable()
              .default(null)
              .transform((t) => t || null),
            texts: z.record(z.string(), z.string().trim().max(200)).default({}),
          })
          .strict(),
      )
      .max(MAX_PRIZES),
    holdDays: z.number().int().min(0).max(365).nullable().default(null),
    mastersShare: z.boolean().default(false),
  })
  .strict()
  .superRefine((r, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    const kpis = r.score.map((s) => s.kpi);
    if (new Set(kpis).size !== kpis.length) issue(['score'], 'The same result is counted twice');
    if (!r.score.some((s) => Number(s.points) > 0))
      issue(['score'], 'At least one result has to give points');
    if (r.tie === 'KPI' && !r.tieKpi) issue(['tieKpi'], 'Pick the result that decides a tie');
    if (new Set(r.prizes.map((p) => p.id)).size !== r.prizes.length)
      issue(['prizes'], 'A prize is listed twice');
    const sorted = [...r.prizes].sort((a, b) => a.from - b.from);
    sorted.forEach((p, i) => {
      if (p.to < p.from)
        issue(['prizes'], `Prize for places ${p.from} to ${p.to}: the last place comes first`);
      if (!p.cents && !p.text)
        issue(['prizes'], `The prize for place ${p.from} needs money or a description`);
      const before = sorted[i - 1];
      if (before && before.to >= p.from) issue(['prizes'], `Two prizes cover place ${p.from}`);
    });
  }) satisfies z.ZodType<CompetitionRules, unknown>;

/** Stored rules, or null when they no longer read. Prizes come out by place. */
export function readCompetitionRules(value: unknown): CompetitionRules | null {
  const r = competitionRulesSchema.safeParse(value);
  return r.success ? { ...r.data, prizes: [...r.data.prizes].sort((a, b) => a.from - b.from) } : null;
}
