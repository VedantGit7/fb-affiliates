import { z } from 'zod';

/** Staff adding a partner by hand. The partner chooses their own password from the invitation email. */
export const affiliateCreateSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().email('Invalid email address').max(254),
  /** Add them as a sub-affiliate under this partner (their master) */
  masterId: z.string().trim().min(1).max(40).optional(),
  /** In international form (+ and the country code); checked with normalisePhone */
  phone: z.string().trim().max(32).optional(),
  /** A commission plan of their own, from now (needs plans.manage) */
  planId: z.string().trim().min(1).max(40).optional(),
});
