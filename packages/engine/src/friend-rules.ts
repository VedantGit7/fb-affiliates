/** Checking what staff enter for refer a friend (SPEC RAF-2). What it means is in @fb/shared/friends. */
import { normaliseCountry } from '@fb/shared/countries';
import {
  codePatternError,
  FRIEND_FRAUD_RULES,
  FRIEND_PART_KEYS,
  FRIEND_TEXT_KEYS,
  type FriendFraudKey,
  type FriendPart,
  type FriendRules,
  type FriendTextKey,
  isFontList,
  MAX_FRIEND_TEXT,
  MAX_REWARD_ROWS,
  MAX_SITES,
  SHARE_BUTTON_KEYS,
  type ShareButton,
  siteOrigin,
} from '@fb/shared/friends';
import { z } from 'zod';

const whole = (min: number, max: number, what: string) =>
  z
    .number({ error: `${what}: enter a number` })
    .int(`${what}: a whole number`)
    .min(min, `${what}: at least ${min}`)
    .max(max, `${what}: at most ${max.toLocaleString('en-GB')}`);

const reward = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('DISCOUNT'), percent: whole(1, 100, 'Discount') }).strict(),
    z
      .object({ kind: z.literal('CREDIT'), cents: whole(1, 100_000_00, 'Challenge credit (in cents)') })
      .strict(),
    z.object({ kind: z.literal('CASH'), cents: whole(1, 100_000_00, 'Cash (in cents)') }).strict(),
  ])
  .nullable();

const countries = z
  .object({
    mode: z.enum(['all', 'only', 'except']),
    codes: z
      .array(z.string())
      .max(250)
      .transform((list, ctx) => {
        const out = new Set<string>();
        for (const c of list) {
          const code = normaliseCountry(c);
          if (!code) ctx.addIssue({ code: 'custom', message: `“${c}” is not a country code` });
          else out.add(code);
        }
        return [...out].sort();
      }),
  })
  .strict()
  .refine((c) => c.mode === 'all' || c.codes.length > 0, 'Name at least one country, or take every country')
  .transform((c) => (c.mode === 'all' ? { mode: 'all' as const, codes: [] } : c));

export const friendRulesSchema = z
  .object({
    rewards: z
      .array(
        z
          .object({
            id: z.string().min(1).max(40),
            productIds: z.array(z.string().min(1).max(64)).max(200),
            referrer: reward,
            friend: reward,
          })
          .strict()
          .refine((r) => r.referrer || r.friend, 'A row gives something to the trader, the friend or both'),
      )
      .min(1, 'Add at least one reward')
      .max(MAX_REWARD_ROWS),
    welcomePercent: whole(1, 100, 'Welcome discount').nullable(),
    waitDays: whole(0, 365, 'Waiting time'),
    purchasesPerFriend: whole(0, 1000, 'Purchases per friend'),
    resets: z.boolean(),
    minSaleCents: whole(0, 1_000_000_00, 'Smallest sale'),
    perMonth: whole(1, 100_000, 'Friends per month').nullable(),
    total: whole(1, 1_000_000, 'Friends in all').nullable(),
    needsPurchase: z.boolean(),
    partnerTradersInvite: z.boolean(),
    partnersInvite: z.boolean(),
    memberCountries: countries,
    friendCountries: countries,
    partnerTradersCount: z.boolean(),
    partialRefund: z.enum(['TAKE_BACK', 'KEEP']),
    codeDays: whole(1, 3650, 'Reward codes').nullable(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const every = r.rewards.filter((x) => x.productIds.length === 0).length;
    if (every > 1)
      ctx.addIssue({ code: 'custom', path: ['rewards'], message: 'Only one row can be for every product' });
    const named = r.rewards.flatMap((x) => [...new Set(x.productIds)]);
    if (new Set(named).size < named.length)
      ctx.addIssue({ code: 'custom', path: ['rewards'], message: 'A product is in two rows' });
    if (new Set(r.rewards.map((x) => x.id)).size < r.rewards.length)
      ctx.addIssue({ code: 'custom', path: ['rewards'], message: 'Two rows have the same ID' });
  });

/** Stored rules, or null when they cannot be read. */
export function readFriendRules(v: unknown): FriendRules | null {
  const r = friendRulesSchema.safeParse(v);
  return r.success ? r.data : null;
}

const pattern = z
  .string()
  .trim()
  .toUpperCase()
  .superRefine((v, ctx) => {
    const error = codePatternError(v);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });

export const friendSettingsSchema = z
  .object({
    codePattern: pattern,
    rewardCodePattern: pattern,
    linkDays: whole(1, 365, 'Days to sign up'),
    landingUrl: z
      .url({ protocol: /^https?$/, error: 'Enter a whole address, e.g. https://fundedbeyond.com/friends' })
      .max(2048)
      .nullable(),
    typedCodes: z.boolean(),
    approval: z.enum(['STAFF', 'AUTO']),
    creditBy: z.enum(['CODE', 'WEBSITE']),
    traderPlatform: z.string().regex(/^[a-z0-9_]{2,32}$/),
    sites: z
      .array(z.string())
      .max(MAX_SITES)
      .transform((list, ctx) => {
        const out = new Set<string>();
        for (const s of list) {
          const origin = siteOrigin(s);
          if (!origin)
            ctx.addIssue({
              code: 'custom',
              message: `“${s}” is not a website address: use https:// and the host only, e.g. https://app.example.com`,
            });
          else out.add(origin);
        }
        return [...out];
      }),
  })
  .strict();

const specs = new Map(FRIEND_FRAUD_RULES.map((d) => [d.key as string, d]));
export const friendFraudSchema = z
  .object({
    threshold: whole(1, 100, 'Review from'),
    rules: z
      .array(
        z
          .object({
            key: z
              .string()
              .refine((k) => specs.has(k), 'There is no such rule') as unknown as z.ZodType<FriendFraudKey>,
            enabled: z.boolean(),
            weight: whole(0, 100, 'Points'),
            params: z.record(z.string(), z.number().int()),
          })
          .strict()
          .superRefine((r, ctx) => {
            for (const s of specs.get(r.key)?.paramSpecs ?? []) {
              const v = r.params[s.key];
              if (v == null || v < s.min || v > s.max)
                ctx.addIssue({ code: 'custom', message: `${s.label}: from ${s.min} to ${s.max}` });
            }
          }),
      )
      .max(50),
  })
  .strict();

const colour = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Pick a colour');
export const friendLookSchema = z
  .object({
    accent: colour,
    background: colour,
    card: colour,
    text: colour,
    corners: whole(0, 40, 'Corners'),
    font: z.string().trim().refine(isFontList, 'A font is a list of names, e.g. Inter, sans-serif'),
    parts: z
      .array(
        z
          .object({ key: z.enum(FRIEND_PART_KEYS as [FriendPart, ...FriendPart[]]), on: z.boolean() })
          .strict(),
      )
      .max(FRIEND_PART_KEYS.length)
      .refine((p) => new Set(p.map((x) => x.key)).size === p.length, 'A part is there twice'),
    share: z
      .array(z.enum(SHARE_BUTTON_KEYS as [ShareButton, ...ShareButton[]]))
      .max(SHARE_BUTTON_KEYS.length),
    texts: z.record(
      z.string().regex(/^[a-z]{2}$/),
      z
        .partialRecord(
          z.enum(FRIEND_TEXT_KEYS as [FriendTextKey, ...FriendTextKey[]]),
          z.string().trim().max(MAX_FRIEND_TEXT, `A text can have at most ${MAX_FRIEND_TEXT} characters`),
        )
        .transform((row) => Object.fromEntries(Object.entries(row).filter(([, v]) => v))),
    ),
  })
  .strict();
