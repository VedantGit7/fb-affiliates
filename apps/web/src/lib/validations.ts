import { z } from 'zod';

/** Staff adding a partner by hand. The partner chooses their own password from the invitation email. */
export const affiliateCreateSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().email('Invalid email address').max(254),
  /** Add them as a sub-affiliate under this partner (their master) */
  masterId: z.string().trim().min(1).max(40).optional(),
  /** In international form (+ and the country code); checked with normalisePhone */
  phone: z.string().trim().max(32).optional(),
  /** A commission plan of their own (needs plans.manage), from today or from `planFrom` */
  planId: z.string().trim().min(1).max(40).optional(),
  /** The day the plan starts (YYYY-MM-DD, UTC), today or later */
  planFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the day the plan starts')
    .optional(),
  /** Where they live (picks the compliance profile and country plans); checked by the route */
  country: z.string().trim().max(60).optional(),
  companyName: z.string().trim().max(200).optional(),
  telegram: z.string().trim().max(64).optional(),
  groupId: z.string().trim().min(1).max(40).optional(),
  managerId: z.string().trim().min(1).max(40).optional(),
  tags: z.array(z.string().max(64)).max(50).optional(),
  /** The language of the invitation and their portal (one switched on for the programme) */
  locale: z.string().trim().max(8).optional(),
  /** A promo code of their own from the start (6.70; needs promo.manage) */
  promoCode: z
    .object({
      code: z.string().trim().min(1).max(40),
      discountType: z.enum(['PERCENTAGE', 'FIXED']),
      discountValue: z.coerce.number().positive('The discount must be above 0').max(100_000),
    })
    .strict()
    .optional(),
});
